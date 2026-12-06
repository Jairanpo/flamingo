package clickup

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

// fakeClickup answers like ClickUp for token "pk_good" in team 9.
func fakeClickup(t *testing.T) (*httptest.Server, *map[string]any, *atomic.Int32) {
	sent := map[string]any{}
	var spaceCalls atomic.Int32
	taskTags := []string{"youtube", "old"}
	var created []string
	var link any // nil: the field is empty
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "pk_good" {
			w.WriteHeader(http.StatusUnauthorized)
			w.Write([]byte(`{"err":"Token invalid","ECODE":"OAUTH_025"}`))
			return
		}
		switch {
		case r.Method == "GET" && r.URL.Path == "/team":
			w.Write([]byte(`{"teams":[{"id":"9","name":"Home"}]}`))
		case r.Method == "GET" && r.URL.Path == "/team/9/space":
			spaceCalls.Add(1)
			w.Write([]byte(`{"spaces":[{"id":"s1","name":"Study"}]}`))
		case r.Method == "GET" && r.URL.Path == "/space/s1/folder":
			w.Write([]byte(`{"folders":[{"id":"f1","name":"Courses","lists":[{"id":"l2","name":"Video"}]}]}`))
		case r.Method == "GET" && r.URL.Path == "/space/s1/list":
			w.Write([]byte(`{"lists":[{"id":"l1","name":"Learning"}]}`))
		case r.Method == "POST" && r.URL.Path == "/list/l1/task":
			json.NewDecoder(r.Body).Decode(&sent)
			json.NewEncoder(w).Encode(map[string]any{"id": "86b7gjt36", "name": sent["name"],
				"url": "https://app.clickup.com/t/86b7gjt36"})
		case r.Method == "GET" && r.URL.Path == "/task/86b7gjt36":
			tags := []map[string]any{}
			for _, tg := range taskTags {
				tags = append(tags, map[string]any{"name": tg})
			}
			json.NewEncoder(w).Encode(map[string]any{"id": "86b7gjt36", "name": "Alpha Course",
				"url": "https://app.clickup.com/t/86b7gjt36", "tags": tags, "space": map[string]any{"id": "s1"},
				"custom_fields": []map[string]any{{"id": "f1", "name": "Link", "type": "url", "value": link},
					{"id": "f2", "name": "Points", "type": "number", "value": 3}}})
		case r.Method == "GET" && r.URL.Path == "/list/l1/field":
			w.Write([]byte(`{"fields":[{"id":"f1","name":"Link","type":"url"},{"id":"f3","name":"Due","type":"date"}]}`))
		case r.Method == "POST" && r.URL.Path == "/task/86b7gjt36/field/f1":
			var b map[string]any
			json.NewDecoder(r.Body).Decode(&b)
			link, _ = b["value"].(string)
		case r.Method == "POST" && r.URL.Path == "/space/s1/tag":
			created = append(created, r.URL.Path)
		case strings.HasPrefix(r.URL.Path, "/task/86b7gjt36/tag/"):
			tg := strings.TrimPrefix(r.URL.Path, "/task/86b7gjt36/tag/")
			if r.Method == "POST" {
				taskTags = append(taskTags, tg)
			} else {
				out := []string{}
				for _, x := range taskTags {
					if x != tg {
						out = append(out, x)
					}
				}
				taskTags = out
			}
		default:
			t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
			w.WriteHeader(500)
		}
	}))
	t.Cleanup(ts.Close)
	return ts, &sent, &spaceCalls
}

func TestTeamsAndLists(t *testing.T) {
	ts, _, spaceCalls := fakeClickup(t)
	c := &Client{API: ts.URL}
	ctx := context.Background()

	if _, err := c.Teams(ctx, "pk_bad"); !IsClickupError(err) {
		t.Fatalf("bad token: %v", err)
	}
	teams, err := c.Teams(ctx, "pk_good")
	if err != nil || len(teams) != 1 || teams[0].ID != 9 || teams[0].Name != "Home" {
		t.Fatalf("teams = %v %v", teams, err)
	}
	a := Account{Token: "pk_good", Team: 9}
	lists, err := c.Lists(ctx, a)
	if err != nil {
		t.Fatal(err)
	}
	want := []List{{"l1", "Learning", "Study"}, {"l2", "Video", "Study / Courses"}}
	if len(lists) != 2 || lists[0] != want[0] || lists[1] != want[1] {
		t.Fatalf("lists = %v", lists)
	}
	c.Lists(ctx, a)
	if n := spaceCalls.Load(); n != 1 {
		t.Fatalf("lists fetched %d times", n)
	}
}

func TestTaskAndTags(t *testing.T) {
	ts, sent, _ := fakeClickup(t)
	c := &Client{API: ts.URL}
	a := Account{Token: "pk_good", Team: 9}
	ctx := context.Background()

	task, err := c.CreateTask(ctx, a, "l1", "Alpha Course", "https://www.youtube.com/playlist?list=PL1")
	if err != nil || task != (Task{"86b7gjt36", "Alpha Course", "https://app.clickup.com/t/86b7gjt36"}) {
		t.Fatalf("task = %v %v", task, err)
	}
	if (*sent)["description"] != "https://www.youtube.com/playlist?list=PL1" {
		t.Fatalf("sent %v", *sent)
	}

	// Tags: the automatic ones always, the rest as asked; "old" goes,
	// "youtube" was already there.
	got, err := c.SetTags(ctx, a, task.ID, []string{" Math ", "math", "YouTube"})
	if err != nil || strings.Join(got.Tags, ",") != "flamingo,youtube,math" {
		t.Fatalf("set tags = %v %v", got.Tags, err)
	}
	if f, err := c.ListLinkFields(ctx, a, "l1"); err != nil || len(f) != 1 || f[0] != (LinkField{"f1", "Link", ""}) {
		t.Fatalf("list fields = %v %v", f, err)
	}
	if err := c.SetField(ctx, a, task.ID, "f1", "https://youtu.be/x"); err != nil {
		t.Fatal(err)
	}
	now, err := c.GetTask(ctx, a, task.ID)
	if len(now.LinkFields) != 1 || now.LinkFields[0] != (LinkField{"f1", "Link", "https://youtu.be/x"}) {
		t.Fatalf("link fields = %v", now.LinkFields)
	}
	if err != nil || strings.Join(now.Tags, ",") != "youtube,flamingo,math" || now.SpaceID != "s1" {
		t.Fatalf("task now = %+v %v", now, err)
	}

}
