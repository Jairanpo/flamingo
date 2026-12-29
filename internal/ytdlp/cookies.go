package ytdlp

import (
	"errors"
	"fmt"
	"os"
	"strings"
)

// Some videos YouTube only shows to a signed-in account: members-only
// ones, age-restricted ones. For those, and only those, yt-dlp is run a
// second time with the cookies of the person's own YouTube sign-in
// (Runner.Cookies, a Netscape cookies.txt). Everything else goes out
// signed out, so the account is used as little as possible.

// ErrNoSignIn: a video needs a YouTube sign-in and none is set up.
var ErrNoSignIn = errors.New("YouTube only shows this to signed-in viewers")

// NeedsSignIn says whether yt-dlp's complaint is YouTube asking for a
// signed-in viewer (members-only, age check, "confirm you're not a bot").
func NeedsSignIn(msg string) bool {
	m := strings.ToLower(msg)
	for _, k := range []string{"channel's members", "members-only", "join this channel",
		"sign in to confirm", "login required", "use --cookies"} {
		if strings.Contains(m, k) {
			return true
		}
	}
	return false
}

// HasSignIn: a cookies file is set up and there.
func (r Runner) HasSignIn() bool {
	if r.Cookies == "" {
		return false
	}
	st, err := os.Stat(r.Cookies)
	return err == nil && st.Mode().IsRegular() && st.Size() > 0
}

// signedIn is this runner with the sign-in added. yt-dlp writes its cookie
// jar back when it is done, so it gets a private copy (the real file may
// be read-only, and is never changed behind the person's back); done
// removes the copy.
func (r Runner) signedIn() (Runner, func(), error) {
	b, err := os.ReadFile(r.Cookies)
	if err != nil || len(b) == 0 {
		return r, func() {}, fmt.Errorf("%w (no YouTube sign-in set up for Flamingo)", ErrNoSignIn)
	}
	f, err := os.CreateTemp("", "flamingo-cookies-*.txt")
	if err != nil {
		return r, func() {}, err
	}
	done := func() { os.Remove(f.Name()) }
	if err := f.Chmod(0o600); err != nil {
		f.Close()
		done()
		return r, func() {}, err
	}
	if _, err := f.Write(b); err != nil {
		f.Close()
		done()
		return r, func() {}, err
	}
	f.Close()
	out := r
	out.ExtraArgs = append(append([]string{}, r.ExtraArgs...), "--cookies", f.Name())
	out.Cookies = ""
	return out, done, nil
}

// signInHint turns a "needs a sign-in" failure into what to do about it.
func (r Runner) signInHint(vid, msg string, tried bool) error {
	if BotCheck(msg) {
		// Not about this video: YouTube is wary of this connection for a
		// while (many requests in a row, or an old yt-dlp).
		return fmt.Errorf("yt-dlp %s: YouTube is asking this connection to prove it is not a bot. "+
			"Flamingo tried IPv4 and IPv6 (when the server has it). It usually passes on its own: "+
			"try again in an hour. If it keeps happening, update yt-dlp (YTDLP_VERSION in "+
			"deploy/Dockerfile) and redeploy", vid)
	}
	if tried {
		return fmt.Errorf("yt-dlp %s: %s — your YouTube sign-in could not open it either "+
			"(is that account a member? if so the sign-in may have expired: run "+
			"scripts/youtube-cookies.sh again)", vid, msg)
	}
	return fmt.Errorf("yt-dlp %s: %s — %w: run scripts/youtube-cookies.sh to give Flamingo "+
		"your YouTube sign-in", vid, msg, ErrNoSignIn)
}
