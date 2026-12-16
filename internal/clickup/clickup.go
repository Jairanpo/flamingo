// Package clickup talks to ClickUp's API v2, enough of it to make a task
// and run a timer on it. The page never calls ClickUp itself: it asks this
// server, which knows each person's token.
package clickup

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const DefaultAPI = "https://api.clickup.com/api/v2"

// listsTTL: lists change rarely, and walking spaces and folders costs a few
// requests; a short memory keeps reopening the picker quick.
const listsTTL = 5 * time.Minute

// Error is something the person needs to read, not a stack trace.
type Error struct {
	Msg    string
	Status int // ClickUp's HTTP status; 0 when it could not be reached
}

func (e *Error) Error() string { return e.Msg }

// IsClickupError reports whether err is one to show the person.
func IsClickupError(err error) bool {
	var ce *Error
	return errors.As(err, &ce)
}

// Account is one person's way in: their token and the workspace (a "team"
// in ClickUp's API) timers run in.
type Account struct {
	Token string
	Team  int64
}

// Team is a ClickUp workspace.
type Team struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

// List is where tasks live; Path says where it sits ("Space / Folder").
type List struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Path string `json:"path"`
}

// Task is the part of a task Flamingo keeps.
type Task struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	URL  string `json:"url"`
}

// Client is shared by every user; caches are kept per token and team.
type Client struct {
	API  string // DefaultAPI when empty
	HTTP *http.Client

	mu    sync.Mutex
	lists map[string]listsHit
}

type listsHit struct {
	at    time.Time
	lists []List
}

func (c *Client) api() string {
	if c.API == "" {
		return DefaultAPI
	}
	return c.API
}

func (c *Client) http() *http.Client {
	if c.HTTP == nil {
		return &http.Client{Timeout: 15 * time.Second}
	}
	return c.HTTP
}

func (c *Client) call(ctx context.Context, token, method, path string, body, out any) error {
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.api()+path, rd)
	if err != nil {
		return err
	}
	// A personal token goes as it is: no "Bearer" in front.
	req.Header.Set("Authorization", token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.http().Do(req)
	if err != nil {
		return &Error{Msg: "could not reach ClickUp: " + err.Error()}
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode == 401 {
		return &Error{Msg: "ClickUp rejected the API token — paste it again in your account (your name, top right)",
			Status: resp.StatusCode}
	}
	if resp.StatusCode >= 300 {
		var e struct {
			Err string `json:"err"`
		}
		detail := strings.TrimSpace(string(raw))
		if json.Unmarshal(raw, &e) == nil && e.Err != "" {
			detail = e.Err
		}
		if len(detail) > 300 {
			detail = detail[:300]
		}
		if detail == "" {
			detail = resp.Status
		}
		return &Error{Msg: fmt.Sprintf("ClickUp said %d: %s", resp.StatusCode, detail), Status: resp.StatusCode}
	}
	if out == nil || len(bytes.TrimSpace(raw)) == 0 {
		return nil
	}
	return json.Unmarshal(raw, out)
}

// ClickUp writes ids as strings; teams' are numbers in a string.
type idString string

func (s *idString) UnmarshalJSON(b []byte) error {
	var v any
	if err := json.Unmarshal(b, &v); err != nil {
		return err
	}
	switch x := v.(type) {
	case string:
		*s = idString(x)
	case float64:
		*s = idString(strconv.FormatInt(int64(x), 10))
	}
	return nil
}

// Teams lists the workspaces a token can reach. It doubles as the check
// that a pasted token works.
func (c *Client) Teams(ctx context.Context, token string) ([]Team, error) {
	var r struct {
		Teams []struct {
			ID   idString `json:"id"`
			Name string   `json:"name"`
		} `json:"teams"`
	}
	if err := c.call(ctx, token, "GET", "/team", nil, &r); err != nil {
		return nil, err
	}
	out := []Team{}
	for _, t := range r.Teams {
		id, err := strconv.ParseInt(string(t.ID), 10, 64)
		if err == nil && id > 0 {
			out = append(out, Team{ID: id, Name: t.Name})
		}
	}
	return out, nil
}

type named struct {
	ID   idString `json:"id"`
	Name string   `json:"name"`
}

// Lists is every list in the account's workspace that is not archived,
// sorted by where it sits.
func (c *Client) Lists(ctx context.Context, a Account) ([]List, error) {
	key := fmt.Sprintf("%s|%d", a.Token, a.Team)
	c.mu.Lock()
	hit, ok := c.lists[key]
	c.mu.Unlock()
	if ok && time.Since(hit.at) < listsTTL {
		return hit.lists, nil
	}
	var spaces struct {
		Spaces []named `json:"spaces"`
	}
	if err := c.call(ctx, a.Token, "GET", fmt.Sprintf("/team/%d/space?archived=false", a.Team), nil, &spaces); err != nil {
		return nil, err
	}
	out := []List{}
	for _, sp := range spaces.Spaces {
		var folders struct {
			Folders []struct {
				named
				Lists []named `json:"lists"`
			} `json:"folders"`
		}
		if err := c.call(ctx, a.Token, "GET", fmt.Sprintf("/space/%s/folder?archived=false", sp.ID), nil, &folders); err != nil {
			return nil, err
		}
		for _, f := range folders.Folders {
			for _, l := range f.Lists {
				out = append(out, List{ID: string(l.ID), Name: l.Name, Path: sp.Name + " / " + f.Name})
			}
		}
		var loose struct {
			Lists []named `json:"lists"`
		}
		if err := c.call(ctx, a.Token, "GET", fmt.Sprintf("/space/%s/list?archived=false", sp.ID), nil, &loose); err != nil {
			return nil, err
		}
		for _, l := range loose.Lists {
			out = append(out, List{ID: string(l.ID), Name: l.Name, Path: sp.Name})
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Path != out[j].Path {
			return strings.ToLower(out[i].Path) < strings.ToLower(out[j].Path)
		}
		return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
	})
	c.mu.Lock()
	if c.lists == nil {
		c.lists = map[string]listsHit{}
	}
	c.lists[key] = listsHit{time.Now(), out}
	c.mu.Unlock()
	return out, nil
}

// CreateTask makes a task in a list.
func (c *Client) CreateTask(ctx context.Context, a Account, listID, name, description string) (Task, error) {
	var t struct {
		ID   idString `json:"id"`
		Name string   `json:"name"`
		URL  string   `json:"url"`
	}
	err := c.call(ctx, a.Token, "POST", "/list/"+listID+"/task",
		map[string]any{"name": name, "description": description}, &t)
	if err != nil {
		return Task{}, err
	}
	if t.ID == "" {
		return Task{}, &Error{Msg: "ClickUp did not say which task it made"}
	}
	return Task{ID: string(t.ID), Name: t.Name, URL: t.URL}, nil
}

// RenameTask changes a task's name in ClickUp.
func (c *Client) RenameTask(ctx context.Context, a Account, taskID, name string) (Task, error) {
	var t struct {
		ID   idString `json:"id"`
		Name string   `json:"name"`
		URL  string   `json:"url"`
	}
	if err := c.call(ctx, a.Token, "PUT", "/task/"+url.PathEscape(taskID),
		map[string]any{"name": name}, &t); err != nil {
		return Task{}, err
	}
	out := Task{ID: string(t.ID), Name: t.Name, URL: t.URL}
	if out.ID == "" {
		out.ID = taskID
	}
	if out.Name == "" {
		out.Name = name
	}
	return out, nil
}

// AutoTags are on every task Flamingo makes, and stay on: the sheet does
// not let them go, and saving puts them back if they were taken off in
// ClickUp.
var AutoTags = []string{"flamingo", "youtube"}

// NormTags is a tag list as ClickUp keeps it: trimmed, lowercase, each once,
// in the order given, the automatic ones first.
func NormTags(in []string) []string {
	out := []string{}
	seen := map[string]bool{}
	for _, t := range append(append([]string{}, AutoTags...), in...) {
		t = strings.ToLower(strings.Join(strings.Fields(t), " "))
		if t == "" || len(t) > 64 || seen[t] {
			continue
		}
		seen[t] = true
		out = append(out, t)
	}
	return out
}

// TaskInfo is a task as ClickUp has it now.
type TaskInfo struct {
	Task
	Tags []string `json:"tags"`
	// The task's link (URL) custom fields, with what each holds now.
	LinkFields []LinkField `json:"link_fields"`
	SpaceID    string      `json:"-"`
}

// LinkField is a custom field of type URL; Value is "" when empty.
type LinkField struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Value string `json:"value"`
}

type fieldJSON struct {
	ID    idString        `json:"id"`
	Name  string          `json:"name"`
	Type  string          `json:"type"`
	Value json.RawMessage `json:"value"`
}

// linkFields keeps the URL fields, in ClickUp's order.
func linkFields(in []fieldJSON) []LinkField {
	out := []LinkField{}
	for _, f := range in {
		if f.Type != "url" {
			continue
		}
		var v string
		_ = json.Unmarshal(f.Value, &v)
		out = append(out, LinkField{ID: string(f.ID), Name: f.Name, Value: v})
	}
	return out
}

// ListLinkFields is the URL custom fields a task made in this list has.
func (c *Client) ListLinkFields(ctx context.Context, a Account, listID string) ([]LinkField, error) {
	var r struct {
		Fields []fieldJSON `json:"fields"`
	}
	if err := c.call(ctx, a.Token, "GET", "/list/"+url.PathEscape(listID)+"/field", nil, &r); err != nil {
		return nil, err
	}
	return linkFields(r.Fields), nil
}

// SetField writes a custom field's value on a task.
func (c *Client) SetField(ctx context.Context, a Account, taskID, fieldID, value string) error {
	return c.call(ctx, a.Token, "POST", "/task/"+url.PathEscape(taskID)+"/field/"+url.PathEscape(fieldID),
		map[string]any{"value": value}, nil)
}

// GetTask reads a task, with its tags.
func (c *Client) GetTask(ctx context.Context, a Account, taskID string) (TaskInfo, error) {
	var t struct {
		ID   idString `json:"id"`
		Name string   `json:"name"`
		URL  string   `json:"url"`
		Tags []struct {
			Name string `json:"name"`
		} `json:"tags"`
		Space struct {
			ID idString `json:"id"`
		} `json:"space"`
		CustomFields []fieldJSON `json:"custom_fields"`
	}
	if err := c.call(ctx, a.Token, "GET", "/task/"+url.PathEscape(taskID), nil, &t); err != nil {
		return TaskInfo{}, err
	}
	out := TaskInfo{Task: Task{ID: string(t.ID), Name: t.Name, URL: t.URL}, Tags: []string{},
		SpaceID: string(t.Space.ID), LinkFields: linkFields(t.CustomFields)}
	for _, tg := range t.Tags {
		out.Tags = append(out.Tags, strings.ToLower(tg.Name))
	}
	return out, nil
}

// SetTags makes a task's tags exactly want (normalized, with the automatic
// ones): what is missing is added, what is extra is taken off. A tag new
// to the space is created there first.
func (c *Client) SetTags(ctx context.Context, a Account, taskID string, want []string) (TaskInfo, error) {
	want = NormTags(want)
	t, err := c.GetTask(ctx, a, taskID)
	if err != nil {
		return t, err
	}
	have := map[string]bool{}
	for _, tg := range t.Tags {
		have[tg] = true
	}
	keep := map[string]bool{}
	for _, tg := range want {
		keep[tg] = true
		if have[tg] {
			continue
		}
		// Creating a tag the space already has fails; that is fine, the
		// add below is what counts.
		_ = c.call(ctx, a.Token, "POST", "/space/"+url.PathEscape(t.SpaceID)+"/tag",
			map[string]any{"tag": map[string]any{"name": tg}}, nil)
		if err := c.call(ctx, a.Token, "POST",
			"/task/"+url.PathEscape(taskID)+"/tag/"+url.PathEscape(tg), nil, nil); err != nil {
			return t, err
		}
	}
	for _, tg := range t.Tags {
		if keep[tg] {
			continue
		}
		if err := c.call(ctx, a.Token, "DELETE",
			"/task/"+url.PathEscape(taskID)+"/tag/"+url.PathEscape(tg), nil, nil); err != nil {
			return t, err
		}
	}
	t.Tags = want
	return t, nil
}
