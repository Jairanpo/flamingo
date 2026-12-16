package library

import (
	"context"
	"errors"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/Jairanpo/flamingo/internal/clickup"
	"github.com/Jairanpo/flamingo/internal/secret"
)

// Time is tracked in ClickUp, against one task per source: a playlist or a
// channel. The task is made from Flamingo, in a list the person picks once.

// ErrNoClickup: the user has not connected ClickUp.
var ErrNoClickup = errors.New("ClickUp is not connected for you")

// ClickupSettings is what the page may know about the connection; the
// token itself never leaves the server.
type ClickupSettings struct {
	Connected bool   `json:"connected"`
	Team      int64  `json:"team"`
	ListID    string `json:"list_id"`
	ListName  string `json:"list_name"`
	// The URL custom field links go in; "" when none.
	LinkFieldID   string `json:"link_field_id"`
	LinkFieldName string `json:"link_field_name"`
}

// ClickupAccount opens the user's sealed token.
func (l *Lib) ClickupAccount(ctx context.Context, box *secret.Box) (clickup.Account, ClickupSettings, error) {
	var sealed []byte
	var set ClickupSettings
	var listID, listName, fieldID, fieldName *string
	err := l.Pool.QueryRow(ctx, `
		SELECT clac_token_sealed, clac_team_id, clac_list_id, clac_list_name,
		       clac_link_field_id, clac_link_field_name
		  FROM clickup_accounts WHERE user_id = $1`, l.User).Scan(&sealed, &set.Team, &listID, &listName,
		&fieldID, &fieldName)
	if errors.Is(err, pgx.ErrNoRows) {
		return clickup.Account{}, set, ErrNoClickup
	}
	if err != nil {
		return clickup.Account{}, set, err
	}
	set.Connected = true
	if listID != nil {
		set.ListID = *listID
	}
	if listName != nil {
		set.ListName = *listName
	}
	if fieldID != nil {
		set.LinkFieldID = *fieldID
	}
	if fieldName != nil {
		set.LinkFieldName = *fieldName
	}
	if box == nil {
		return clickup.Account{}, set, errors.New("this server has no secret key")
	}
	tok, err := box.Open(sealed)
	if err != nil {
		return clickup.Account{}, set, err
	}
	return clickup.Account{Token: string(tok), Team: set.Team}, set, nil
}

// ClickupSettingsOf is the connection as the page sees it.
func (l *Lib) ClickupSettingsOf(ctx context.Context) (ClickupSettings, error) {
	_, set, err := l.ClickupAccount(ctx, nil)
	if errors.Is(err, ErrNoClickup) || set.Connected {
		return set, nil
	}
	return set, err
}

// SetMyClickup seals and stores the user's token and workspace. A new
// token keeps the chosen list only when the workspace stays the same.
func (l *Lib) SetMyClickup(ctx context.Context, box *secret.Box, token string, team int64) error {
	token = strings.TrimSpace(token)
	if token == "" || team <= 0 {
		return badInput("a token and a workspace are needed")
	}
	sealed, err := box.Seal([]byte(token))
	if err != nil {
		return err
	}
	_, err = l.Pool.Exec(ctx, `
		INSERT INTO clickup_accounts (user_id, clac_token_sealed, clac_team_id) VALUES ($1, $2, $3)
		ON CONFLICT (user_id) DO UPDATE SET
		    clac_token_sealed = EXCLUDED.clac_token_sealed,
		    clac_team_id      = EXCLUDED.clac_team_id,
		    clac_list_id      = CASE WHEN clickup_accounts.clac_team_id = EXCLUDED.clac_team_id
		                             THEN clickup_accounts.clac_list_id END,
		    clac_list_name    = CASE WHEN clickup_accounts.clac_team_id = EXCLUDED.clac_team_id
		                             THEN clickup_accounts.clac_list_name END,
		    clac_link_field_id = CASE WHEN clickup_accounts.clac_team_id = EXCLUDED.clac_team_id
		                              THEN clickup_accounts.clac_link_field_id END,
		    clac_link_field_name = CASE WHEN clickup_accounts.clac_team_id = EXCLUDED.clac_team_id
		                                THEN clickup_accounts.clac_link_field_name END`,
		l.User, sealed, team)
	return err
}

// SetClickupList remembers the list the last task was made in, so the
// next playlist's sheet starts there.
func (l *Lib) SetClickupList(ctx context.Context, id, name string) error {
	id, name = strings.TrimSpace(id), clip(strings.TrimSpace(name), 256)
	if id == "" || len(id) > 32 {
		return badInput("pick a list")
	}
	tag, err := l.Pool.Exec(ctx, `
		UPDATE clickup_accounts SET clac_list_id = $2, clac_list_name = $3 WHERE user_id = $1`,
		l.User, id, name)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNoClickup
	}
	return nil
}

// SetClickupLinkField remembers the URL field the last link was written
// to; an empty id means links are not written to a field.
func (l *Lib) SetClickupLinkField(ctx context.Context, id, name string) error {
	_, err := l.Pool.Exec(ctx, `
		UPDATE clickup_accounts SET clac_link_field_id = $2, clac_link_field_name = $3 WHERE user_id = $1`,
		l.User, nullIfEmpty(clip(strings.TrimSpace(id), 64)), nullIfEmpty(clip(strings.TrimSpace(name), 256)))
	return err
}

// ClearClickup disconnects. The tasks chosen for sources stay, so
// connecting again picks up where it was.
func (l *Lib) ClearClickup(ctx context.Context) error {
	_, err := l.Pool.Exec(ctx, `DELETE FROM clickup_accounts WHERE user_id = $1`, l.User)
	return err
}

// SourceTasks is {source id: task} for the user's sources that have one.
func (l *Lib) SourceTasks(ctx context.Context) (map[string]clickup.Task, error) {
	rows, err := l.Pool.Query(ctx, `
		SELECT cust_source, cust_task_id, cust_task_name, cust_task_url
		  FROM clickup_source_tasks WHERE user_id = $1`, l.User)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]clickup.Task{}
	for rows.Next() {
		var src string
		var t clickup.Task
		if err := rows.Scan(&src, &t.ID, &t.Name, &t.URL); err != nil {
			return nil, err
		}
		out[src] = t
	}
	return out, rows.Err()
}

// SetSourceTask files a source's time under a task from now on.
func (l *Lib) SetSourceTask(ctx context.Context, source string, t clickup.Task) error {
	_, err := l.Pool.Exec(ctx, `
		INSERT INTO clickup_source_tasks (user_id, cust_source, cust_task_id, cust_task_name, cust_task_url)
		VALUES ($1, $2, $3, $4, $5)
		ON CONFLICT (user_id, cust_source) DO UPDATE SET
		    cust_task_id = EXCLUDED.cust_task_id, cust_task_name = EXCLUDED.cust_task_name,
		    cust_task_url = EXCLUDED.cust_task_url`,
		l.User, source, clip(t.ID, 32), clip(t.Name, 512), clip(t.URL, 512))
	return err
}

// A collection is tracked like a source: its task is filed under
// "COLL:<id>", beside the sources' own ids.
const CollPrefix = "COLL:"

// CollSource is a collection's id as ClickUp tasks know it.
func CollSource(id int32) string { return CollPrefix + strconv.Itoa(int(id)) }

func collOf(source string) (int32, bool) {
	if !strings.HasPrefix(source, CollPrefix) {
		return 0, false
	}
	n, err := strconv.ParseInt(strings.TrimPrefix(source, CollPrefix), 10, 32)
	return int32(n), err == nil && n > 0
}

// TrackedSource is one of the user's sources, as a task is made for it.
type TrackedSource struct {
	ID      string
	Kind    string // channel | playlist | collection
	Title   string
	Channel string        // the channel's @handle, else its name
	Task    *clickup.Task // nil: none yet
	Made    bool          // a playlist made in Flamingo from video links
	Site    string        // a made playlist's page on its maker's site
}

// TaskName is what a new task is called unless the person changes it:
// "[@channel] Playlist name", so ClickUp shows whose it is. A channel's own
// task is just "[@channel] Channel name".
func (s TrackedSource) TaskName() string {
	if s.Channel == "" {
		return s.Title
	}
	return "[" + s.Channel + "] " + s.Title
}

// YouTubeURL is the source's page on YouTube, for the task's description.
// A made playlist has none: its site page stands in, when it was given.
func (s TrackedSource) YouTubeURL(chanID string) string {
	if s.Kind == "collection" {
		return "" // videos from many places: no one page holds them
	}
	if s.Made {
		return s.Site
	}
	if s.Kind == "playlist" && !strings.HasPrefix(s.ID, "PICKS:") {
		return "https://www.youtube.com/playlist?list=" + s.ID
	}
	return "https://www.youtube.com/channel/" + chanID
}

// TrackedSourceOf is one of the user's sources by id, with its task.
func (l *Lib) TrackedSourceOf(ctx context.Context, source string) (TrackedSource, string, error) {
	if id, ok := collOf(source); ok {
		return l.trackedCollection(ctx, source, id)
	}
	var s TrackedSource
	var chanID string
	var tid, tname, turl, site *string
	err := l.Pool.QueryRow(ctx, `
		SELECT s.src_id, s.src_kind, COALESCE(s.src_title, s.chan_name, ''), COALESCE(s.chan_id, ''),
		       COALESCE(NULLIF(trim(s.chan_handle), ''), trim(s.chan_name), ''),
		       t.cust_task_id, t.cust_task_name, t.cust_task_url,
		       p.play_made_by IS NOT NULL, p.play_site_url
		  FROM user_sources($1) s
		  LEFT JOIN clickup_source_tasks t ON t.user_id = $1 AND t.cust_source = s.src_id
		  LEFT JOIN playlists p ON p.play_id = s.src_id
		 WHERE s.src_id = $2`, l.User, source).Scan(&s.ID, &s.Kind, &s.Title, &chanID, &s.Channel,
		&tid, &tname, &turl, &s.Made, &site)
	if errors.Is(err, pgx.ErrNoRows) {
		return s, "", ErrUnknownSource
	}
	if err != nil {
		return s, "", err
	}
	if site != nil {
		s.Site = *site
	}
	if tid != nil {
		s.Task = &clickup.Task{ID: *tid, Name: *tname, URL: *turl}
	}
	return s, chanID, nil
}

// trackedCollection is one of the user's collections, with its task. A
// collection mixes creators, so its task is named after it alone.
func (l *Lib) trackedCollection(ctx context.Context, source string, id int32) (TrackedSource, string, error) {
	s := TrackedSource{ID: source, Kind: "collection"}
	var tid, tname, turl *string
	err := l.Pool.QueryRow(ctx, `
		SELECT c.coll_name, t.cust_task_id, t.cust_task_name, t.cust_task_url
		  FROM collections c
		  LEFT JOIN clickup_source_tasks t ON t.user_id = $1 AND t.cust_source = $3
		 WHERE c.user_id = $1 AND c.coll_id = $2`, l.User, id, source).Scan(&s.Title, &tid, &tname, &turl)
	if errors.Is(err, pgx.ErrNoRows) {
		return s, "", ErrUnknownSource
	}
	if err != nil {
		return s, "", err
	}
	if tid != nil {
		s.Task = &clickup.Task{ID: *tid, Name: *tname, URL: *turl}
	}
	return s, "", nil
}

// TaskSourceFor is the source a video's time counts towards: the one (or
// the collection) it was opened from, else one of the user's sources or
// collections holding it that already has a task, else a playlist holding
// it, else its channel, else a collection holding it.
func (l *Lib) TaskSourceFor(ctx context.Context, vid, from string) (TrackedSource, error) {
	var id string
	err := l.Pool.QueryRow(ctx, `
		SELECT id FROM (
		    SELECT s.src_id::text AS id, s.src_kind::text AS kind, t.cust_task_id
		      FROM user_sources($1) s
		      JOIN user_source_videos($1) sv ON sv.src_id = s.src_id AND sv.vid_id = $2
		      LEFT JOIN clickup_source_tasks t ON t.user_id = $1 AND t.cust_source = s.src_id
		    UNION ALL
		    SELECT $4 || c.coll_id, 'collection', t.cust_task_id
		      FROM collections c
		      JOIN collection_videos cv ON cv.coll_id = c.coll_id AND cv.vid_id = $2
		      LEFT JOIN clickup_source_tasks t ON t.user_id = $1 AND t.cust_source = $4 || c.coll_id
		     WHERE c.user_id = $1
		) x
		 ORDER BY id = $3 DESC, cust_task_id IS NOT NULL DESC,
		          kind = 'playlist' DESC, kind = 'collection', id
		 LIMIT 1`, l.User, vid, from, CollPrefix).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return TrackedSource{}, ErrUnknownSource
	}
	if err != nil {
		return TrackedSource{}, err
	}
	s, _, err := l.TrackedSourceOf(ctx, id)
	return s, err
}
