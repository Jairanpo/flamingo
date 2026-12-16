package server

import (
	"errors"
	"net/http"
	"net/url"
	"strings"

	"github.com/Jairanpo/flamingo/internal/clickup"
	"github.com/Jairanpo/flamingo/internal/library"
)

// Each person's own ClickUp account, reached from here. Every source
// (playlist or channel) gets its own task, set up from its sheet: name,
// list and tags. The timer itself is started in ClickUp.

func (s *Server) routesClickup(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/clickup/account", s.requireUser(s.apiClickupAccount))
	mux.HandleFunc("PUT /api/clickup/account", s.requireUser(s.apiClickupConnect))
	mux.HandleFunc("DELETE /api/clickup/account", s.requireUser(s.apiClickupDisconnect))
	mux.HandleFunc("GET /api/clickup/lists", s.requireUser(s.apiClickupLists))
	mux.HandleFunc("GET /api/clickup/for", s.requireUser(s.apiClickupFor))
	mux.HandleFunc("GET /api/clickup/setup", s.requireUser(s.apiClickupSetup))
	mux.HandleFunc("POST /api/clickup/task", s.requireUser(s.apiClickupTask))
	mux.HandleFunc("PUT /api/clickup/task", s.requireUser(s.apiClickupUpdate))
	mux.HandleFunc("GET /api/clickup/fields", s.requireUser(s.apiClickupFields))
	mux.HandleFunc("POST /api/clickup/rename", s.requireUser(s.apiClickupRename))
}

func (s *Server) clickupFail(w http.ResponseWriter, err error) {
	if clickup.IsClickupError(err) {
		fail(w, http.StatusBadGateway, err.Error())
		return
	}
	s.failErr(w, err)
}

// clickupAccount is the signed-in user's account; ok is false (and the
// answer written) when there is none to use.
func (s *Server) clickupAccount(w http.ResponseWriter, r *http.Request, l *library.Lib) (clickup.Account, library.ClickupSettings, bool) {
	a, set, err := l.ClickupAccount(r.Context(), s.box)
	if errors.Is(err, library.ErrNoClickup) {
		fail(w, http.StatusConflict, "ClickUp is not connected for you — add your API token in your account (your name, top right)")
		return a, set, false
	}
	if err != nil {
		s.log.Error("clickup account", "user", l.User, "err", err)
		fail(w, http.StatusInternalServerError, "your ClickUp token could not be read on the server")
		return a, set, false
	}
	return a, set, true
}

func (s *Server) accountJSON(set library.ClickupSettings) map[string]any {
	return map[string]any{"connected": set.Connected, "team": set.Team,
		"list_id": set.ListID, "list_name": set.ListName, "can_store": s.box != nil}
}

// apiClickupAccount says whether the person has connected ClickUp, and
// where new tasks go. The token never comes back.
func (s *Server) apiClickupAccount(w http.ResponseWriter, r *http.Request) {
	l, err := s.lib(r)
	if err != nil {
		s.failErr(w, err)
		return
	}
	set, err := l.ClickupSettingsOf(r.Context())
	if err != nil {
		s.failErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, s.accountJSON(set))
}

// apiClickupConnect takes {token, team?}. The token is checked by asking
// ClickUp for its workspaces; with more than one and none named, the
// answer is 409 with the choices, and the page asks again with one.
func (s *Server) apiClickupConnect(w http.ResponseWriter, r *http.Request) {
	if s.box == nil {
		fail(w, http.StatusConflict, "this server has no secret key, so it cannot keep ClickUp tokens")
		return
	}
	b := body(r)
	tok := strings.TrimSpace(str(b, "token"))
	if tok == "" || len(tok) > 200 {
		fail(w, http.StatusBadRequest, "paste your ClickUp API token")
		return
	}
	l, err := s.lib(r)
	if err != nil {
		s.failErr(w, err)
		return
	}
	teams, err := s.clickup.Teams(r.Context(), tok)
	if err != nil {
		s.clickupFail(w, err)
		return
	}
	var team int64
	if f, ok := num(b, "team"); ok {
		for _, t := range teams {
			if float64(t.ID) == f {
				team = t.ID
			}
		}
		if team == 0 {
			fail(w, http.StatusBadRequest, "that token cannot reach that workspace")
			return
		}
	} else if len(teams) == 1 {
		team = teams[0].ID
	}
	if team == 0 {
		if len(teams) == 0 {
			fail(w, http.StatusBadRequest, "that token reaches no ClickUp workspace")
			return
		}
		writeJSON(w, http.StatusConflict, map[string]any{"error": "pick a workspace", "teams": teams})
		return
	}
	if err := l.SetMyClickup(r.Context(), s.box, tok, team); err != nil {
		s.failErr(w, err)
		return
	}
	set, err := l.ClickupSettingsOf(r.Context())
	if err != nil {
		s.failErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, s.accountJSON(set))
}

func (s *Server) apiClickupDisconnect(w http.ResponseWriter, r *http.Request) {
	l, err := s.lib(r)
	if err != nil {
		s.failErr(w, err)
		return
	}
	if err := l.ClearClickup(r.Context()); err != nil {
		s.failErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, s.accountJSON(library.ClickupSettings{}))
}

// apiClickupLists is every list in the workspace, to pick where new tasks go.
func (s *Server) apiClickupLists(w http.ResponseWriter, r *http.Request) {
	l, err := s.lib(r)
	if err != nil {
		s.failErr(w, err)
		return
	}
	a, _, ok := s.clickupAccount(w, r, l)
	if !ok {
		return
	}
	lists, err := s.clickup.Lists(r.Context(), a)
	if err != nil {
		s.clickupFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"lists": lists})
}

func sourceTaskJSON(src library.TrackedSource) map[string]any {
	var task any
	if src.Task != nil {
		task = src.Task
	}
	return map[string]any{"source": map[string]any{"id": src.ID, "kind": src.Kind, "title": src.Title},
		"task": task}
}

// apiClickupFor is which source and task a video's time would go to.
func (s *Server) apiClickupFor(w http.ResponseWriter, r *http.Request) {
	l, err := s.lib(r)
	if err != nil {
		s.failErr(w, err)
		return
	}
	qs := r.URL.Query()
	vid := qs.Get("video")
	if !vidRE.MatchString(vid) {
		fail(w, http.StatusNotFound, "unknown video")
		return
	}
	src, err := l.TaskSourceFor(r.Context(), vid, qs.Get("source"))
	if errors.Is(err, library.ErrUnknownSource) {
		writeJSON(w, http.StatusOK, map[string]any{"source": nil, "task": nil})
		return
	}
	if err != nil {
		s.failErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, sourceTaskJSON(src))
}

// tagList reads a JSON array of strings, or a comma separated string.
func tagList(b map[string]any, k string) []string {
	switch v := b[k].(type) {
	case []any:
		out := []string{}
		for _, x := range v {
			if t, ok := x.(string); ok {
				out = append(out, t)
			}
		}
		return out
	case string:
		return strings.Split(v, ",")
	}
	return nil
}

// apiClickupSetup is what a source's sheet needs: the task it has (read
// from ClickUp now, so tags changed there show), or what a new one would
// be called and where it would go.
func (s *Server) apiClickupSetup(w http.ResponseWriter, r *http.Request) {
	l, err := s.lib(r)
	if err != nil {
		s.failErr(w, err)
		return
	}
	src, _, err := l.TrackedSourceOf(r.Context(), r.URL.Query().Get("source"))
	if err != nil {
		s.failErr(w, err)
		return
	}
	a, set, ok := s.clickupAccount(w, r, l)
	if !ok {
		return
	}
	out := sourceTaskJSON(src)
	out["name"] = src.TaskName()
	out["link"] = s.flamingoLink(src.ID)
	out["link_field"] = set.LinkFieldID
	out["list_id"] = set.ListID
	out["auto_tags"] = clickup.AutoTags
	if src.Task != nil {
		t, err := s.clickup.GetTask(r.Context(), a, src.Task.ID)
		if err != nil {
			// Still show what Flamingo knows; the tags wait for ClickUp.
			out["error"] = err.Error()
		} else {
			out["task"] = t
			if t.Name != src.Task.Name || t.URL != src.Task.URL {
				_ = l.SetSourceTask(r.Context(), src.ID, t.Task)
			}
		}
	}
	writeJSON(w, http.StatusOK, out)
}

// apiClickupTask takes {source, name, list, tags} and makes the source's
// task: in that list, with the source's YouTube link as its description,
// tagged flamingo and youtube plus the tags given.
func (s *Server) apiClickupTask(w http.ResponseWriter, r *http.Request) {
	b := body(r)
	l, err := s.lib(r)
	if err != nil {
		s.failErr(w, err)
		return
	}
	src, chanID, err := l.TrackedSourceOf(r.Context(), str(b, "source"))
	if err != nil {
		s.failErr(w, err)
		return
	}
	if src.Task != nil {
		fail(w, http.StatusConflict, "this source already has a task")
		return
	}
	a, _, ok := s.clickupAccount(w, r, l)
	if !ok {
		return
	}
	lists, err := s.clickup.Lists(r.Context(), a)
	if err != nil {
		s.clickupFail(w, err)
		return
	}
	var list *clickup.List
	for i := range lists {
		if lists[i].ID == str(b, "list") {
			list = &lists[i]
		}
	}
	if list == nil {
		fail(w, http.StatusBadRequest, "pick the list the task goes in")
		return
	}
	name := strings.TrimSpace(str(b, "name"))
	if name == "" {
		name = src.TaskName()
	}
	if len(name) > 500 {
		name = name[:500]
	}
	// No one YouTube page for it (a collection, a made playlist without a
	// site): the description leads back to Flamingo instead.
	desc := src.YouTubeURL(chanID)
	if desc == "" {
		desc = s.flamingoLink(src.ID)
	}
	task, err := s.clickup.CreateTask(r.Context(), a, list.ID, name, desc)
	if err != nil {
		s.clickupFail(w, err)
		return
	}
	if task.Name == "" {
		task.Name = name
	}
	// Kept before tagging, so a tag ClickUp refuses does not leave a task
	// Flamingo has forgotten.
	if err := l.SetSourceTask(r.Context(), src.ID, task); err != nil {
		s.failErr(w, err)
		return
	}
	_ = l.SetClickupList(r.Context(), list.ID, list.Name)
	src.Task = &task
	out := sourceTaskJSON(src)
	info, err := s.clickup.SetTags(r.Context(), a, task.ID, tagList(b, "tags"))
	if err != nil {
		out["error"] = "the task was made, but its tags were not set: " + err.Error()
		writeJSON(w, http.StatusOK, out)
		return
	}
	if _, asked := b["link_field"]; asked {
		if err := s.writeLink(r, l, a, &info, str(b, "link_field"), s.flamingoLink(src.ID)); err != nil {
			out["error"] = "the task was made, but its link was not saved: " + err.Error()
		}
	}
	out["task"] = info
	writeJSON(w, http.StatusOK, out)
}

// apiClickupRename takes {source, name?} and renames the source's task in
// ClickUp: to the name given, else the one Flamingo would give it now (a
// collection's own name; "[@channel] Playlist" for a playlist).
func (s *Server) apiClickupRename(w http.ResponseWriter, r *http.Request) {
	b := body(r)
	l, err := s.lib(r)
	if err != nil {
		s.failErr(w, err)
		return
	}
	src, _, err := l.TrackedSourceOf(r.Context(), str(b, "source"))
	if err != nil {
		s.failErr(w, err)
		return
	}
	if src.Task == nil {
		fail(w, http.StatusConflict, "this has no ClickUp task yet")
		return
	}
	name := strings.TrimSpace(str(b, "name"))
	if name == "" {
		name = src.TaskName()
	}
	if len(name) > 500 {
		name = name[:500]
	}
	a, _, ok := s.clickupAccount(w, r, l)
	if !ok {
		return
	}
	task, err := s.clickup.RenameTask(r.Context(), a, src.Task.ID, name)
	if err != nil {
		s.clickupFail(w, err)
		return
	}
	if task.URL == "" {
		task.URL = src.Task.URL
	}
	if err := l.SetSourceTask(r.Context(), src.ID, task); err != nil {
		s.failErr(w, err)
		return
	}
	src.Task = &task
	writeJSON(w, http.StatusOK, sourceTaskJSON(src))
}

// flamingoLink opens a source in Flamingo itself: what the task's link
// field holds, so ClickUp leads back here rather than to YouTube. (The
// YouTube link stays in the task's description, for reference.)
func (s *Server) flamingoLink(source string) string {
	q := url.Values{"source": {source}}
	if c, ok := strings.CutPrefix(source, library.CollPrefix); ok {
		q = url.Values{"collection": {c}}
	}
	return strings.TrimRight(s.cfg.PublicURL, "/") + "/?" + q.Encode()
}

// writeLink puts the source's Flamingo link in one of the task's URL
// fields, and remembers that field for the next sheet. An empty field id
// writes nothing and forgets it.
func (s *Server) writeLink(r *http.Request, l *library.Lib, a clickup.Account, t *clickup.TaskInfo, fieldID, link string) error {
	if fieldID == "" {
		return l.SetClickupLinkField(r.Context(), "", "")
	}
	for i, f := range t.LinkFields {
		if f.ID != fieldID {
			continue
		}
		if f.Value != link {
			if err := s.clickup.SetField(r.Context(), a, t.ID, f.ID, link); err != nil {
				return err
			}
			t.LinkFields[i].Value = link
		}
		return l.SetClickupLinkField(r.Context(), f.ID, f.Name)
	}
	return &clickup.Error{Msg: "that task has no such link field (fields belong to lists in ClickUp)"}
}

// apiClickupFields is the URL fields a task made in a list would have.
func (s *Server) apiClickupFields(w http.ResponseWriter, r *http.Request) {
	l, err := s.lib(r)
	if err != nil {
		s.failErr(w, err)
		return
	}
	a, _, ok := s.clickupAccount(w, r, l)
	if !ok {
		return
	}
	list := r.URL.Query().Get("list")
	if list == "" || len(list) > 32 {
		fail(w, http.StatusBadRequest, "pick a list")
		return
	}
	fields, err := s.clickup.ListLinkFields(r.Context(), a, list)
	if err != nil {
		s.clickupFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"fields": fields})
}

// apiClickupUpdate takes {source, tags, link_field?}: the task's tags
// become exactly those, plus flamingo and youtube, which always stay; with
// link_field, the source's link is written to that field.
func (s *Server) apiClickupUpdate(w http.ResponseWriter, r *http.Request) {
	b := body(r)
	l, err := s.lib(r)
	if err != nil {
		s.failErr(w, err)
		return
	}
	src, _, err := l.TrackedSourceOf(r.Context(), str(b, "source"))
	if err != nil {
		s.failErr(w, err)
		return
	}
	if src.Task == nil {
		fail(w, http.StatusConflict, "this source has no task yet")
		return
	}
	a, _, ok := s.clickupAccount(w, r, l)
	if !ok {
		return
	}
	info, err := s.clickup.SetTags(r.Context(), a, src.Task.ID, tagList(b, "tags"))
	if err != nil {
		s.clickupFail(w, err)
		return
	}
	if _, asked := b["link_field"]; asked {
		if err := s.writeLink(r, l, a, &info, str(b, "link_field"), s.flamingoLink(src.ID)); err != nil {
			s.clickupFail(w, err)
			return
		}
	}
	out := sourceTaskJSON(src)
	out["task"] = info
	writeJSON(w, http.StatusOK, out)
}
