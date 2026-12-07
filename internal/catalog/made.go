package catalog

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/Jairanpo/flamingo/internal/ytdlp"
)

// A made playlist is one built in Flamingo from video links, in the order
// given: a course that lives on its maker's own site while its videos sit
// unlisted on YouTube. It is stored as a playlist (id FM…), so the rest of
// the app, ClickUp included, treats it like any other.

// MadePrefix starts a made playlist's id. YouTube's own never start so.
const MadePrefix = "FM"

// MaxMadeVideos caps one made playlist: each video is its own request.
const MaxMadeVideos = 500

// ErrNotYours: the playlist to change was not made by this user.
var ErrNotYours = errors.New("that playlist is not one you made")

// MakeSpec is a made playlist as asked for. ID "" makes a new one.
type MakeSpec struct {
	ID     string
	Name   string
	Site   string   // the course's page on its maker's site; optional
	Videos []string // video ids, in watching order
}

// ParseVideoLinks reads video links (or bare ids) separated by spaces,
// commas or new lines, in order. A repeat keeps its first place. It names
// the first thing it could not read.
func ParseVideoLinks(text string) ([]string, error) {
	seen := map[string]bool{}
	var out []string
	for _, tok := range strings.FieldsFunc(text, func(r rune) bool {
		return r == ',' || r == ' ' || r == '\n' || r == '\r' || r == '\t'
	}) {
		id := videoIDOf(tok)
		if id == "" {
			return nil, fmt.Errorf("%q is not a YouTube video link", clipText(tok, 80))
		}
		if !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out, nil
}

// videoIDOf is the video a link points at, even one that also names a
// playlist (watch?v=…&list=…): here, the video is what was meant.
func videoIDOf(tok string) string {
	tok = strings.TrimSpace(tok)
	if ytdlp.IsVideoID(tok) {
		return tok
	}
	if id := ytdlp.VideoID(tok); id != "" {
		return id
	}
	if u, err := url.Parse(tok); err == nil && strings.Contains(u.Host, "youtube.com") {
		if v := u.Query().Get("v"); ytdlp.IsVideoID(v) {
			return v
		}
	}
	return ""
}

func clipText(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n]) + "…"
	}
	return s
}

var madeIDRE = regexp.MustCompile(`^` + MadePrefix + `[A-Za-z0-9]{20}$`)

// IsMadeID: the id is a made playlist's.
func IsMadeID(s string) bool { return madeIDRE.MatchString(s) }

// CheckMake tidies a spec and says what is wrong with it, in words for the
// person who filled the form.
func CheckMake(spec MakeSpec) (MakeSpec, error) {
	spec.Name = strings.TrimSpace(spec.Name)
	spec.Site = strings.TrimSpace(spec.Site)
	switch {
	case spec.ID != "" && !IsMadeID(spec.ID):
		return spec, fmt.Errorf("that is not a playlist made in Flamingo")
	case spec.Name == "":
		return spec, fmt.Errorf("give the playlist a name")
	case len([]rune(spec.Name)) > 256:
		return spec, fmt.Errorf("the name is too long (256 at most)")
	case len(spec.Videos) == 0:
		return spec, fmt.Errorf("paste the links of its videos, one per line")
	case len(spec.Videos) > MaxMadeVideos:
		return spec, fmt.Errorf("%d videos at most", MaxMadeVideos)
	}
	if spec.Site != "" {
		u, err := url.Parse(spec.Site)
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || len(spec.Site) > 512 {
			return spec, fmt.Errorf("the site link should start with https://")
		}
	}
	return spec, nil
}

// Make reads each video's details from YouTube (unlisted ones too: their
// link is enough), then stores the playlist in the order given and puts it
// in the user's library under the name given. Changing one replaces its
// videos with the new list.
func (c *Catalog) Make(ctx context.Context, user int32, spec MakeSpec, progress func(string)) (Result, error) {
	spec, err := CheckMake(spec)
	if err != nil {
		return Result{}, err
	}
	if spec.ID != "" {
		var by *int32
		err := c.Pool.QueryRow(ctx, `SELECT play_made_by FROM playlists WHERE play_id = $1`, spec.ID).Scan(&by)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && (by == nil || *by != user)) {
			return Result{}, ErrNotYours
		}
		if err != nil {
			return Result{}, err
		}
	}
	var meta ytdlp.Meta
	var entries []ytdlp.Entry
	for i := 0; i < len(spec.Videos); i += 50 {
		end := min(i+50, len(spec.Videos))
		if progress != nil {
			progress(fmt.Sprintf("reading videos %d–%d of %d…", i+1, end, len(spec.Videos)))
		}
		m, es, err := c.YT.List(ctx, ytdlp.PicksURL+strings.Join(spec.Videos[i:end], ","), 0)
		if err != nil {
			return Result{}, err
		}
		if meta.ChannelID == "" {
			meta = m
		}
		for _, e := range es {
			e.Position = len(entries)
			entries = append(entries, e)
		}
	}
	if progress != nil {
		progress(fmt.Sprintf("%d found — filing", len(entries)))
	}
	id := spec.ID
	if id == "" {
		if id, err = newMadeID(); err != nil {
			return Result{}, err
		}
	}
	var site *string
	if spec.Site != "" {
		site = &spec.Site
	}
	res := Result{SourceID: id, Kind: "playlist", Name: spec.Name, Total: len(entries)}
	err = pgx.BeginFunc(ctx, c.Pool, func(tx pgx.Tx) error {
		// The channel and the videos, as for picks.
		if _, err := save(ctx, tx, meta, entries, false); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO playlists (play_id, chan_id, plse_code, play_title, play_synced_at,
			                       play_made_by, play_site_url)
			VALUES ($1, $2, 'COURSE', $3, now(), $4, $5)
			ON CONFLICT (play_id) DO UPDATE SET
				chan_id = EXCLUDED.chan_id, play_title = EXCLUDED.play_title,
				play_site_url = EXCLUDED.play_site_url, play_synced_at = now()`,
			id, meta.ChannelID, spec.Name, user, site); err != nil {
			return err
		}
		known := map[string]bool{}
		rows, err := tx.Query(ctx, `DELETE FROM playlist_videos WHERE play_id = $1 RETURNING vid_id`, id)
		if err != nil {
			return err
		}
		for rows.Next() {
			var v string
			if err := rows.Scan(&v); err != nil {
				return err
			}
			known[v] = true
		}
		if err := rows.Err(); err != nil {
			return err
		}
		res.New = countNew(entries, known)
		b := &pgx.Batch{}
		for _, e := range entries {
			b.Queue(`INSERT INTO playlist_videos (play_id, vid_id, plvi_position) VALUES ($1, $2, $3)`,
				id, e.ID, e.Position)
		}
		if err := tx.SendBatch(ctx, b).Close(); err != nil {
			return err
		}
		// Its name is the user's label too; making it again brings it back
		// off the shelf.
		_, err = tx.Exec(ctx, `
			INSERT INTO user_playlists (user_id, play_id, uspl_label, uspl_seen_title)
			VALUES ($1, $2, $3, $3)
			ON CONFLICT (user_id, play_id) DO UPDATE SET
				uspl_label = EXCLUDED.uspl_label, uspl_seen_title = EXCLUDED.uspl_seen_title,
				uspl_shelved = false`, user, id, spec.Name)
		return err
	})
	return res, err
}

// Made is one of the user's made playlists as its form shows it: the name
// they gave it, its site link, and its videos' links in order.
func (c *Catalog) Made(ctx context.Context, user int32, id string) (MakeSpec, error) {
	spec := MakeSpec{ID: id}
	var site *string
	err := c.Pool.QueryRow(ctx, `
		SELECT COALESCE(up.uspl_label, p.play_title), p.play_site_url
		  FROM playlists p
		  JOIN user_playlists up ON up.play_id = p.play_id AND up.user_id = $1
		 WHERE p.play_id = $2 AND p.play_made_by = $1`, user, id).Scan(&spec.Name, &site)
	if errors.Is(err, pgx.ErrNoRows) {
		return spec, ErrNotYours
	}
	if err != nil {
		return spec, err
	}
	if site != nil {
		spec.Site = *site
	}
	rows, err := c.Pool.Query(ctx, `
		SELECT vid_id FROM playlist_videos WHERE play_id = $1 ORDER BY plvi_position`, id)
	if err != nil {
		return spec, err
	}
	defer rows.Close()
	for rows.Next() {
		var v string
		if err := rows.Scan(&v); err != nil {
			return spec, err
		}
		spec.Videos = append(spec.Videos, v)
	}
	return spec, rows.Err()
}

const idChars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"

func newMadeID() (string, error) {
	b := make([]byte, 20)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	for i := range b {
		b[i] = idChars[int(b[i])%len(idChars)]
	}
	return MadePrefix + string(b), nil
}
