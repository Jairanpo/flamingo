package server

import (
	"context"
	"testing"
)

func TestChaptersAPI(t *testing.T) {
	ts, pool, s := testServer(t)
	ctx := context.Background()
	seed(t, pool)
	s.cat.YT = fakeYT{}
	s.auth.CreateUser(ctx, "ana", "", "secret-pass", false)
	a := signIn(t, ts.URL, "ana")

	code, got := a.do("GET", "/api/chapters/"+tV1, nil)
	eq(t, "v1 chapters", []any{code, got["chapters"]},
		[]any{200, []map[string]any{{"start": 0, "end": 30, "title": "Intro"}, {"start": 30, "end": 60, "title": "Rest"}}})
	// Stored: YouTube is not asked again, even if it would now say otherwise.
	s.cat.YT = nil
	code, got = a.do("GET", "/api/chapters/"+tV1, nil)
	eq(t, "v1 again", []any{code, len(got["chapters"].([]any))}, []any{200, 2})

	// None found is remembered as none.
	s.cat.YT = fakeYT{}
	code, got = a.do("GET", "/api/chapters/"+tV2, nil)
	eq(t, "v2", []any{code, got["chapters"]}, []any{200, []any{}})
	var checked bool
	pool.QueryRow(ctx, `SELECT vid_chapters_checked_at IS NOT NULL FROM videos WHERE vid_id = $1`, tV2).Scan(&checked)
	eq(t, "v2 checked", checked, true)

	// YouTube failing: none for now, asked again next time.
	code, got = a.do("GET", "/api/chapters/"+tV3, nil)
	eq(t, "v3", []any{code, got["chapters"]}, []any{200, []any{}})
	pool.QueryRow(ctx, `SELECT vid_chapters_checked_at IS NOT NULL FROM videos WHERE vid_id = $1`, tV3).Scan(&checked)
	eq(t, "v3 not checked", checked, false)

	code, _ = a.do("GET", "/api/chapters/zzzzzzzzzzz", nil)
	eq(t, "unknown", code, 404)

	// Descriptions: the chapters lookup already brought v1's and v2's (none),
	// so YouTube is not asked again.
	s.cat.YT = nil
	code, got = a.do("GET", "/api/description/"+tV1, nil)
	eq(t, "v1 description", []any{code, got["description"]}, []any{200, "Slides: https://example.com/slides"})
	code, got = a.do("GET", "/api/description/"+tV2, nil)
	eq(t, "v2 has none", []any{code, got["description"]}, []any{200, ""})
	// YouTube failing: none for now, and still unknown so asked next time.
	s.cat.YT = fakeYT{}
	code, got = a.do("GET", "/api/description/"+tV3, nil)
	eq(t, "v3", []any{code, got["description"]}, []any{200, ""})
	var known bool
	pool.QueryRow(ctx, `SELECT vid_description IS NOT NULL FROM videos WHERE vid_id = $1`, tV3).Scan(&known)
	eq(t, "v3 still unknown", known, false)
	code, _ = a.do("GET", "/api/description/zzzzzzzzzzz", nil)
	eq(t, "unknown description", code, 404)
}
