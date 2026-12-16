package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/Jairanpo/flamingo/internal/clickup"
	"github.com/Jairanpo/flamingo/internal/library"
	"github.com/Jairanpo/flamingo/internal/secret"
)

func TestClickupAPI(t *testing.T) {
	var mu sync.Mutex
	sent := map[string]any{}
	tags := []string{}
	var link any    // the task's Link field; nil: empty
	var renamed any // the name the task was last renamed to
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.Header.Get("Authorization") != "pk_ana" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch {
		case r.URL.Path == "/team":
			w.Write([]byte(`{"teams":[{"id":"9","name":"Home"}]}`))
		case r.URL.Path == "/team/9/space":
			w.Write([]byte(`{"spaces":[{"id":"s1","name":"Study"}]}`))
		case r.URL.Path == "/space/s1/folder":
			w.Write([]byte(`{"folders":[]}`))
		case r.URL.Path == "/space/s1/list":
			w.Write([]byte(`{"lists":[{"id":"l1","name":"Learning"},{"id":"l2","name":"Courses"}]}`))
		case r.Method == "POST" && r.URL.Path == "/list/l2/task":
			sent = map[string]any{}
			json.NewDecoder(r.Body).Decode(&sent)
			json.NewEncoder(w).Encode(map[string]any{"id": "t1", "name": sent["name"], "url": "https://app.clickup.com/t/t1"})
		case r.Method == "GET" && r.URL.Path == "/task/t1":
			ts := []map[string]any{}
			for _, tg := range tags {
				ts = append(ts, map[string]any{"name": tg})
			}
			name := any("[@alpha] Alpha Course")
			if renamed != nil {
				name = renamed
			}
			json.NewEncoder(w).Encode(map[string]any{"id": "t1", "name": name,
				"url": "https://app.clickup.com/t/t1", "tags": ts, "space": map[string]any{"id": "s1"},
				"custom_fields": []map[string]any{{"id": "f1", "name": "Link", "type": "url", "value": link}}})
		case r.Method == "PUT" && r.URL.Path == "/task/t1":
			var b map[string]any
			json.NewDecoder(r.Body).Decode(&b)
			renamed = b["name"]
			json.NewEncoder(w).Encode(map[string]any{"id": "t1", "name": b["name"], "url": "https://app.clickup.com/t/t1"})
		case r.URL.Path == "/list/l2/field":
			w.Write([]byte(`{"fields":[{"id":"f1","name":"Link","type":"url"},{"id":"f9","name":"Size","type":"number"}]}`))
		case r.Method == "POST" && r.URL.Path == "/task/t1/field/f1":
			var b map[string]any
			json.NewDecoder(r.Body).Decode(&b)
			link = b["value"]
		case r.URL.Path == "/space/s1/tag":
		case strings.HasPrefix(r.URL.Path, "/task/t1/tag/"):
			tg := strings.TrimPrefix(r.URL.Path, "/task/t1/tag/")
			if r.Method == "POST" {
				tags = append(tags, tg)
				return
			}
			out := []string{}
			for _, x := range tags {
				if x != tg {
					out = append(out, x)
				}
			}
			tags = out
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer fake.Close()

	ts, pool, s := testServer(t)
	ctx := context.Background()
	seed(t, pool)
	s.clickup = &clickup.Client{API: fake.URL}
	s.box = secret.New([]byte("test key material"))
	s.cfg.PublicURL = "https://flamingo.example/"
	flamingoLink := "https://flamingo.example/?source=" + tPl
	ana, _ := s.auth.CreateUser(ctx, "ana", "", "secret-pass", false)
	s.auth.CreateUser(ctx, "bob", "", "secret-pass", false)
	pool.Exec(ctx, `INSERT INTO user_channels (user_id, chan_id) VALUES ($1, $2)`, ana.ID, tChan)
	pool.Exec(ctx, `INSERT INTO user_playlists (user_id, play_id) VALUES ($1, $2)`, ana.ID, tPl)
	a, b := signIn(t, ts.URL, "ana"), signIn(t, ts.URL, "bob")
	last := func() map[string]any { mu.Lock(); defer mu.Unlock(); return sent }
	nowTags := func() string { mu.Lock(); defer mu.Unlock(); return strings.Join(tags, ",") }

	// Not connected: the sheet says so.
	code, _ := a.do("GET", "/api/clickup/setup?source="+tPl, nil)
	eq(t, "setup unconnected", code, http.StatusConflict)

	// Connecting checks the token; one workspace is picked on its own.
	code, _ = a.do("PUT", "/api/clickup/account", map[string]any{"token": "pk_wrong"})
	eq(t, "bad token", code, http.StatusBadGateway)
	code, st := a.do("PUT", "/api/clickup/account", map[string]any{"token": " pk_ana "})
	eq(t, "connect", []any{code, st["connected"], st["team"], st["token"]}, []any{200, true, 9.0, nil})
	var sealed []byte
	pool.QueryRow(ctx, `SELECT clac_token_sealed FROM clickup_accounts`).Scan(&sealed)
	if string(sealed) == "pk_ana" || len(sealed) == 0 {
		t.Fatal("token stored in the clear")
	}
	_, st = b.do("GET", "/api/clickup/account", nil)
	eq(t, "bob still off", st["connected"], false)

	// The course's sheet: no task yet, the name it would get.
	code, st = a.do("GET", "/api/clickup/setup?source="+tPl, nil)
	eq(t, "setup", []any{code, st["task"], st["name"], st["auto_tags"], st["list_id"], st["link"], st["link_field"]},
		[]any{200, nil, "[@alpha] Alpha Course", []any{"flamingo", "youtube"}, "",
			flamingoLink, ""})
	_, st = a.do("GET", "/api/clickup/fields?list=l2", nil)
	eq(t, "link fields", st["fields"], []any{map[string]any{"id": "f1", "name": "Link", "value": ""}})
	_, st = a.do("GET", "/api/clickup/for?video="+tV2+"&source="+tPl, nil)
	eq(t, "for", []any{st["source"].(map[string]any)["id"], st["task"]}, []any{tPl, nil})

	// Made in the list picked, with the automatic tags and the ones asked.
	code, _ = a.do("POST", "/api/clickup/task", map[string]any{"source": tPl, "list": "nope"})
	eq(t, "unknown list", code, http.StatusBadRequest)
	code, st = a.do("POST", "/api/clickup/task", map[string]any{"source": tPl, "list": "l2",
		"name": "[@alpha] Alpha Course", "tags": []any{"Math", " math "}, "link_field": "f1"})
	eq(t, "task made", []any{code, st["task"].(map[string]any)["id"], st["error"]}, []any{200, "t1", nil})
	eq(t, "task sent", []any{last()["name"], last()["description"]},
		[]any{"[@alpha] Alpha Course", "https://www.youtube.com/playlist?list=" + tPl})
	eq(t, "tags", nowTags(), "flamingo,youtube,math")
	mu.Lock()
	eq(t, "link written", link, flamingoLink)
	link = nil // emptied in ClickUp
	mu.Unlock()
	code, _ = a.do("POST", "/api/clickup/task", map[string]any{"source": tPl, "list": "l2"})
	eq(t, "only one task", code, http.StatusConflict)
	code, _ = a.do("POST", "/api/clickup/task", map[string]any{"source": "PLnotmine", "list": "l2"})
	eq(t, "someone else's source", code, http.StatusNotFound)
	// The next sheet starts in the same list.
	_, st = a.do("GET", "/api/clickup/setup?source="+tChan, nil)
	eq(t, "last list", []any{st["list_id"], st["name"], st["link_field"]}, []any{"l2", "[@alpha] Alpha", "f1"})
	_, st = a.do("GET", "/api/clickup/setup?source="+tPl, nil)
	eq(t, "field read back", st["task"].(map[string]any)["link_fields"], []any{map[string]any{"id": "f1", "name": "Link", "value": ""}})
	code, _ = a.do("PUT", "/api/clickup/task", map[string]any{"source": tPl, "tags": "math", "link_field": "f9"})
	eq(t, "not a link field", code, http.StatusBadGateway)
	code, st = a.do("PUT", "/api/clickup/task", map[string]any{"source": tPl, "tags": "math", "link_field": "f1"})
	eq(t, "link updated", []any{code, st["task"].(map[string]any)["link_fields"].([]any)[0].(map[string]any)["value"]},
		[]any{200, flamingoLink})

	var task any
	for _, src := range a.state("")["sources"].([]any) {
		if m := src.(map[string]any); m["id"] == tPl {
			task = m["task"]
		}
	}
	eq(t, "state shows the task", task,
		map[string]any{"id": "t1", "name": "[@alpha] Alpha Course", "url": "https://app.clickup.com/t/t1"})

	// Tags follow Flamingo; the automatic ones come back even if dropped.
	code, st = a.do("PUT", "/api/clickup/task", map[string]any{"source": tPl, "tags": "physics, Exam"})
	eq(t, "tags saved", []any{code, st["task"].(map[string]any)["tags"]},
		[]any{200, []any{"flamingo", "youtube", "physics", "exam"}})
	eq(t, "tags in clickup", nowTags(), "flamingo,youtube,physics,exam")
	mu.Lock()
	tags = []string{"exam"} // someone took them off in ClickUp
	mu.Unlock()
	_, st = a.do("GET", "/api/clickup/setup?source="+tPl, nil)
	eq(t, "sheet reads clickup", st["task"].(map[string]any)["tags"], []any{"exam"})
	a.do("PUT", "/api/clickup/task", map[string]any{"source": tPl, "tags": []any{"exam"}})
	eq(t, "automatic back", nowTags(), "exam,flamingo,youtube")
	code, _ = a.do("PUT", "/api/clickup/task", map[string]any{"source": tChan, "tags": "x"})
	eq(t, "no task to tag", code, http.StatusConflict)

	// A collection gets a task too: named after it, its link opening it.
	_, st = a.do("POST", "/api/collections", map[string]any{"name": "Mixed"})
	coll := library.CollSource(int32(st["id"].(float64)))
	collLink := "https://flamingo.example/?collection=" + strings.TrimPrefix(coll, library.CollPrefix)
	a.do("POST", "/api/collect/"+tV1, map[string]any{"collection": st["id"]})
	_, st = a.do("GET", "/api/clickup/for?video="+tV1+"&source="+coll, nil)
	eq(t, "for, from the collection", []any{st["source"].(map[string]any)["id"], st["source"].(map[string]any)["kind"], st["task"]},
		[]any{coll, "collection", nil})
	_, st = a.do("GET", "/api/clickup/for?video="+tV1, nil)
	eq(t, "for, its channel first", st["source"].(map[string]any)["id"], tChan)
	code, st = a.do("GET", "/api/clickup/setup?source="+coll, nil)
	eq(t, "collection setup", []any{code, st["name"], st["link"]}, []any{200, "Mixed", collLink})
	code, st = a.do("POST", "/api/clickup/task", map[string]any{"source": coll, "list": "l2"})
	eq(t, "collection task", []any{code, st["error"]}, []any{200, nil})
	eq(t, "collection task sent", []any{last()["name"], last()["description"]}, []any{"Mixed", collLink})
	task = nil
	for _, c := range a.state("")["collections"].([]any) {
		if m := c.(map[string]any); library.CollSource(int32(m["id"].(float64))) == coll {
			task = m["task"]
		}
	}
	eq(t, "state shows the collection's task", task != nil, true)
	_, st = a.do("GET", "/api/clickup/for?video="+tV1, nil)
	eq(t, "for, the collection with a task", st["source"].(map[string]any)["id"], coll)
	// Renamed in Flamingo; its task follows when asked.
	collID := strings.TrimPrefix(coll, library.CollPrefix)
	a.do("POST", "/api/collections", map[string]any{"name": "Other"})
	code, _ = a.do("POST", "/api/collections/rename", map[string]any{"collection": st2num(collID), "name": " other "})
	eq(t, "name taken", code, http.StatusBadRequest)
	code, st = a.do("POST", "/api/collections/rename", map[string]any{"collection": st2num(collID), "name": " Faces & eyes "})
	eq(t, "renamed", []any{code, st["name"]}, []any{200, "Faces & eyes"})
	code, st = a.do("POST", "/api/clickup/rename", map[string]any{"source": coll})
	eq(t, "task renamed", []any{code, st["task"].(map[string]any)["name"]}, []any{200, "Faces & eyes"})
	mu.Lock()
	eq(t, "sent to clickup", renamed, "Faces & eyes")
	mu.Unlock()
	_, st = a.do("GET", "/api/clickup/setup?source="+coll, nil)
	eq(t, "kept", st["task"].(map[string]any)["name"], "Faces & eyes")
	code, _ = a.do("POST", "/api/clickup/rename", map[string]any{"source": tChan})
	eq(t, "no task to rename", code, http.StatusConflict)
	code, _ = b.do("POST", "/api/collections/rename", map[string]any{"collection": st2num(collID), "name": "Mine"})
	eq(t, "not bob's to rename", code, http.StatusBadRequest)

	var bobs int32
	pool.QueryRow(ctx, `INSERT INTO collections (user_id, coll_name) SELECT user_id, 'Bob''s' FROM users
		WHERE user_name = 'bob' RETURNING coll_id`).Scan(&bobs)
	code, _ = a.do("GET", "/api/clickup/setup?source="+library.CollSource(bobs), nil)
	eq(t, "someone else's collection", code, http.StatusNotFound)

	// Disconnecting keeps the tasks, for when it is connected again.
	code, _ = a.do("DELETE", "/api/clickup/account", nil)
	eq(t, "disconnect", code, 200)
	_, st = a.do("GET", "/api/clickup/account", nil)
	eq(t, "account gone", st["connected"], false)
	var n int
	pool.QueryRow(ctx, `SELECT count(*) FROM clickup_source_tasks`).Scan(&n)
	eq(t, "tasks kept", n, 2)
}

func st2num(s string) float64 {
	n, _ := strconv.Atoi(s)
	return float64(n)
}
