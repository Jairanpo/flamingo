# Members-only videos for everyone: open decision

Status: **undecided**, parked 2026-12-15. Today Flamingo uses the owner's own
YouTube cookies (`scripts/youtube-cookies.sh`), which is fine for one person
on their own server but not for a public, worldwide Flamingo.

## The constraint (not legal advice)

YouTube's Terms of Service allow watching only through YouTube's own player
and apps. Fetching streams with yt-dlp breaks them: that is true of all of
Flamingo's streaming and downloads, not only members-only videos. Personal
use is low risk; a public service is what YouTube acts against (blocked
servers, legal notices). Have a lawyer review the whole design before a
public launch.

## Options

1. **YouTube's embedded player for members-only videos** (recommended).
   Flamingo shows YouTube's own player inside its page for those videos.
   People sign in on youtube.com themselves; Flamingo never sees passwords or
   cookies. Within the rules, nothing to set up.
   - YouTube controls that player: some suggestions at the end.
   - Browsers that block third-party cookies (Safari, Firefox) may not carry
     the sign-in into the player. **Test first** with a real members-only
     video (e.g. bGW77uKf12A) in Chrome, Firefox and Safari.
2. **Sign-in kept on each person's own computer**, used by the download
   helper (agent) only, never sent to the server. Much safer than (3), but
   still against YouTube's rules, and each person must export cookies.
3. **Server-side cookies for everyone** (today's approach, scaled up).
   Rejected: thousands of Google sign-ins in one place is a prize for
   attackers, and Google flags accounts used this way.

Not possible: the YouTube Data API (OAuth) can read a person's playlists and
subscriptions, but gives no video streams, and channel memberships are only
visible to the channel's owner.

## Next step when picked up

Build a small test page: the embedded player with the members-only video,
signed in as a member, in each browser. Its result decides between 1 and 2.
