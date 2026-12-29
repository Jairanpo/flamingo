package ytdlp

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A members-only video: refused signed out, played signed in, and the
// cookies handed to yt-dlp are a private copy that is gone afterwards.
func TestSignedInRetry(t *testing.T) {
	dir := t.TempDir()
	seen := filepath.Join(dir, "cookie-args")
	fake := filepath.Join(dir, "yt-dlp")
	script := `#!/bin/sh
for a in "$@"; do
  if [ "$prev" = "--cookies" ]; then
    echo "$a" >> ` + seen + `
    grep -q SID "$a" || { echo "ERROR: [youtube] x: This video is available to this channel's members on level: Class" >&2; exit 1; }
    echo '{"duration": 60, "formats": [{"url": "v", "ext": "mp4", "protocol": "https", "vcodec": "avc1.4d401f", "acodec": "none", "height": 720}], "requested_formats": [{"url": "v", "vcodec": "avc1.4d401f", "acodec": "none"}, {"url": "a", "vcodec": "none", "acodec": "mp4a.40.2"}]}'
    exit 0
  fi
  prev="$a"
done
echo "ERROR: [youtube] x: This video is available to this channel's members on level: Class. Join this channel to get access" >&2
exit 1
`
	if err := os.WriteFile(fake, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()

	// No sign-in set up: the error says what to do.
	_, err := Runner{Path: fake}.Stream(ctx, "aaaaaaaaaa1", 720)
	if !errors.Is(err, ErrNoSignIn) || !strings.Contains(err.Error(), "youtube-cookies.sh") {
		t.Fatalf("without cookies: %v", err)
	}

	cookies := filepath.Join(dir, "youtube.txt")
	os.WriteFile(cookies, []byte("# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tSID\tx\n"), 0o600)
	st, err := Runner{Path: fake, Cookies: cookies}.Stream(ctx, "aaaaaaaaaa1", 720)
	if err != nil || st.Videos[720].URL != "v" {
		t.Fatalf("with cookies: %v %+v", err, st)
	}
	b, _ := os.ReadFile(seen)
	used := strings.TrimSpace(string(b))
	if used == "" || used == cookies {
		t.Fatalf("yt-dlp got %q, want a private copy", used)
	}
	if _, err := os.Stat(used); !os.IsNotExist(err) {
		t.Fatalf("the copy %s is still there", used)
	}

	// Signed in, still refused: the account cannot see it either.
	os.WriteFile(cookies, []byte("# Netscape HTTP Cookie File\n"), 0o600)
	_, err = Runner{Path: fake, Cookies: cookies}.Stream(ctx, "aaaaaaaaaa1", 720)
	if err == nil || !strings.Contains(err.Error(), "could not open it either") {
		t.Fatalf("expired: %v", err)
	}
}

func TestNeedsSignIn(t *testing.T) {
	for msg, want := range map[string]bool{
		"This video is available to this channel's members on level: X":   true,
		"Sign in to confirm your age. This video may be inappropriate":    true,
		"Sign in to confirm you’re not a bot. Use --cookies-from-browser": true,
		"Video unavailable. This video has been removed by the uploader":  false,
	} {
		if NeedsSignIn(msg) != want {
			t.Errorf("%q: got %v", msg, !want)
		}
	}
}

// YouTube's bot check over IPv4 while IPv6 is fine: a second try over
// IPv6 plays it, unless extra_args pinned an IP family.
func TestBotCheckTriesIPv6(t *testing.T) {
	dir := t.TempDir()
	fake := filepath.Join(dir, "yt-dlp")
	runs := filepath.Join(dir, "runs")
	ipv6Failed()
	t.Cleanup(ipv6Failed)
	script := `#!/bin/sh
echo run >> ` + runs + `
for a in "$@"; do
  if [ "$a" = "--force-ipv6" ]; then
    echo '{"duration": 60, "formats": [{"url": "v", "ext": "mp4", "protocol": "https", "vcodec": "avc1.4d401f", "acodec": "none", "height": 720}], "requested_formats": [{"url": "v", "vcodec": "avc1.4d401f", "acodec": "none"}, {"url": "a", "vcodec": "none", "acodec": "mp4a.40.2"}]}'
    exit 0
  fi
done
echo "ERROR: [youtube] x: Sign in to confirm you’re not a bot. Use --cookies-from-browser or --cookies for the authentication." >&2
exit 1
`
	if err := os.WriteFile(fake, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	st, err := Runner{Path: fake}.Stream(ctx, "aaaaaaaaaa1", 720)
	if err != nil || st.Videos[720].URL != "v" {
		t.Fatalf("over IPv6: %v %+v", err, st)
	}
	// IPv6 is remembered: the next video skips the IPv4 refusal.
	if _, err := (Runner{Path: fake}).Stream(ctx, "aaaaaaaaaa2", 720); err != nil {
		t.Fatalf("second video: %v", err)
	}
	if b, _ := os.ReadFile(runs); strings.Count(string(b), "run") != 3 {
		t.Fatalf("yt-dlp ran %d times, want 2 then 1", strings.Count(string(b), "run"))
	}
	ipv6Failed()
	_, err = Runner{Path: fake, ExtraArgs: []string{"-4"}}.Stream(ctx, "aaaaaaaaaa1", 720)
	if err == nil || !strings.Contains(err.Error(), "not a bot") || errors.Is(err, ErrNoSignIn) {
		t.Fatalf("pinned to IPv4: %v", err)
	}
}
