package catalog

import (
	"context"
	"errors"
	"reflect"
	"testing"

	"github.com/Jairanpo/flamingo/internal/ytdlp"
)

func TestParseVideoLinks(t *testing.T) {
	got, err := ParseVideoLinks("https://youtu.be/aaaaaaaaaa1\n" +
		"https://www.youtube.com/watch?v=aaaaaaaaaa2&list=PLx, aaaaaaaaaa3\r\n\n" +
		"https://youtu.be/aaaaaaaaaa1")
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"aaaaaaaaaa1", "aaaaaaaaaa2", "aaaaaaaaaa3"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	if _, err := ParseVideoLinks("https://www.rebelway.net/course"); err == nil {
		t.Fatal("a site link is not a video")
	}
}

func TestMakePlaylist(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	var ana, bob int32
	pool.QueryRow(ctx, `INSERT INTO users (user_name, user_display_name) VALUES ('ana', 'ana') RETURNING user_id`).Scan(&ana)
	pool.QueryRow(ctx, `INSERT INTO users (user_name, user_display_name) VALUES ('bob', 'bob') RETURNING user_id`).Scan(&bob)
	meta := ytdlp.Meta{Kind: "picks", ID: chA, Name: "Picked videos", Owner: "Rebel", Handle: "@rebel",
		ChannelID: chA, Section: "picks"}
	entry := func(id string, pos int) ytdlp.Entry {
		return ytdlp.Entry{ID: id, Title: "lesson " + id, ChannelID: chA, Position: pos}
	}
	f := fake{}
	// Order as pasted: 3, 1, 2. The fake answers each round as yt-dlp would.
	f[ytdlp.PicksURL+"aaaaaaaaaa3,aaaaaaaaaa1,aaaaaaaaaa2"] = struct {
		meta    ytdlp.Meta
		entries []ytdlp.Entry
	}{meta, []ytdlp.Entry{entry("aaaaaaaaaa3", 0), entry("aaaaaaaaaa1", 1), entry("aaaaaaaaaa2", 2)}}
	cat := &Catalog{Pool: pool, YT: f}

	_, err := cat.Make(ctx, ana, MakeSpec{Name: " ", Videos: []string{"aaaaaaaaaa1"}}, nil)
	if err == nil {
		t.Fatal("a name is needed")
	}
	res, err := cat.Make(ctx, ana, MakeSpec{Name: "Pyro Fundamentals", Site: "https://www.rebelway.net/pyro",
		Videos: []string{"aaaaaaaaaa3", "aaaaaaaaaa1", "aaaaaaaaaa2"}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !IsMadeID(res.SourceID) || res.Total != 3 || res.New != 3 || res.Name != "Pyro Fundamentals" {
		t.Fatalf("result %+v", res)
	}
	id := res.SourceID
	got, err := cat.Made(ctx, ana, id)
	if err != nil {
		t.Fatal(err)
	}
	want := MakeSpec{ID: id, Name: "Pyro Fundamentals", Site: "https://www.rebelway.net/pyro",
		Videos: []string{"aaaaaaaaaa3", "aaaaaaaaaa1", "aaaaaaaaaa2"}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("made %+v, want %+v", got, want)
	}
	var owner, section string
	pool.QueryRow(ctx, `SELECT chan_id, plse_code FROM playlists WHERE play_id = $1`, id).Scan(&owner, &section)
	if owner != chA || section != "COURSE" {
		t.Fatalf("owner %s, section %s", owner, section)
	}
	var n int
	pool.QueryRow(ctx, `SELECT count(*) FROM user_sources($1) WHERE src_id = $2 AND src_title = 'Pyro Fundamentals'`,
		ana, id).Scan(&n)
	if n != 1 {
		t.Fatal("not in ana's sources")
	}

	// Someone else cannot read or change it.
	if _, err := cat.Made(ctx, bob, id); !errors.Is(err, ErrNotYours) {
		t.Fatalf("bob read it: %v", err)
	}
	if _, err := cat.Make(ctx, bob, MakeSpec{ID: id, Name: "Mine", Videos: []string{"aaaaaaaaaa1"}}, nil); !errors.Is(err, ErrNotYours) {
		t.Fatalf("bob changed it: %v", err)
	}

	// Changing it: one dropped, the rest reordered, a new name.
	f[ytdlp.PicksURL+"aaaaaaaaaa1,aaaaaaaaaa3"] = struct {
		meta    ytdlp.Meta
		entries []ytdlp.Entry
	}{meta, []ytdlp.Entry{entry("aaaaaaaaaa1", 0), entry("aaaaaaaaaa3", 1)}}
	res, err = cat.Make(ctx, ana, MakeSpec{ID: id, Name: "Pyro 101", Videos: []string{"aaaaaaaaaa1", "aaaaaaaaaa3"}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if res.New != 0 || res.Total != 2 {
		t.Fatalf("changed %+v", res)
	}
	got, _ = cat.Made(ctx, ana, id)
	if got.Name != "Pyro 101" || got.Site != "" || !reflect.DeepEqual(got.Videos, []string{"aaaaaaaaaa1", "aaaaaaaaaa3"}) {
		t.Fatalf("after change %+v", got)
	}

	// A sync reads its videos again, by link, and keeps its order.
	targets, _, err := cat.Targets(ctx, SyncOptions{Source: id})
	if err != nil || len(targets) != 1 || targets[0].Kind != "made" {
		t.Fatalf("targets %+v %v", targets, err)
	}
	if _, err := cat.Sync(ctx, targets[0], 0); err != nil {
		t.Fatal(err)
	}
	got, _ = cat.Made(ctx, ana, id)
	if !reflect.DeepEqual(got.Videos, []string{"aaaaaaaaaa1", "aaaaaaaaaa3"}) {
		t.Fatalf("after sync %v", got.Videos)
	}
}
