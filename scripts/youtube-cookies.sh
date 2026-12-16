#!/usr/bin/env bash
# Gives Flamingo your YouTube sign-in, for members-only (and age-restricted)
# videos only: every other video is still fetched signed out.
#   sudo scripts/youtube-cookies.sh              from Chrome, where you are signed in
#   sudo scripts/youtube-cookies.sh firefox      from another browser
#   sudo scripts/youtube-cookies.sh cookies.txt  from a file you exported
# Only youtube.com and google.com cookies are kept; the rest of the
# browser's cookies never leave this script. Run it again when YouTube
# says the sign-in expired.
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "run it with sudo: sudo $0 ${1:-}" >&2
  exit 1
fi
me=${SUDO_USER:?run it with sudo from your own account}
home=$(getent passwd "$me" | cut -d: -f6)
root="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd)"
src=${1:-chrome}

# The browser's whole cookie jar passes through here: a private folder,
# gone when the script ends however it ends.
work=$(mktemp -d)
chmod 700 "$work"
trap 'rm -rf "$work"' EXIT
chown "$me" "$work"

if [[ -f "$src" ]]; then
  cp "$src" "$work/all.txt"
else
  ytdlp=$(sudo -u "$me" -H bash -lc 'command -v yt-dlp' || true)
  ytdlp=${ytdlp:-$home/.local/bin/yt-dlp}
  [[ -x "$ytdlp" ]] || { echo "yt-dlp not found for $me" >&2; exit 1; }
  echo "Reading your $src cookies (your keyring may ask to unlock)…"
  # One harmless request, signed in, so yt-dlp writes the jar out.
  sudo -u "$me" -H env DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$(id -u "$me")/bus" \
    "$ytdlp" --ignore-config --no-warnings --quiet --cookies-from-browser "$src" \
    --cookies "$work/all.txt" --skip-download --print id \
    "https://www.youtube.com/watch?v=jNQXAC9IVRw" >/dev/null
fi

# Keep YouTube's and Google's sign-in cookies only.
{
  echo "# Netscape HTTP Cookie File"
  awk -F'\t' 'NF >= 7 { d = $1; sub(/^#HttpOnly_/, "", d)
                        if (d ~ /(^|\.)(youtube|google)\.com$/) print }' "$work/all.txt"
} > "$work/youtube.txt"
if ! grep -qE $'\t(SID|__Secure-3PSID|LOGIN_INFO)\t' "$work/youtube.txt"; then
  echo "No YouTube sign-in found in $src: sign in to YouTube there (as the member) and run this again." >&2
  exit 1
fi
echo "Kept $(grep -vc '^#' "$work/youtube.txt") YouTube/Google cookies."

# The server (in Docker, as uid 10001) reads its copy read-only.
install -d -m 700 -o 10001 -g 10001 "$root/deploy/cookies"
install -m 600 -o 10001 -g 10001 "$work/youtube.txt" "$root/deploy/cookies/youtube.txt"
echo "Server: $root/deploy/cookies/youtube.txt"

# This computer's download helper gets its own copy.
conf="$home/.config/flamingo"
if [[ -d "$conf" ]]; then
  install -m 600 -o "$me" -g "$(id -gn "$me")" "$work/youtube.txt" "$conf/youtube-cookies.txt"
  agent="$conf/agent.yaml"
  if [[ -f "$agent" ]] && ! grep -q 'cookies_file' "$agent"; then
    if grep -q '^ytdlp:' "$agent"; then
      sudo -u "$me" sed -i '/^ytdlp:/a\  cookies_file: $HOME/.config/flamingo/youtube-cookies.txt' "$agent"
    else
      printf '\nytdlp:\n  cookies_file: $HOME/.config/flamingo/youtube-cookies.txt\n' \
        | sudo -u "$me" tee -a "$agent" >/dev/null
    fi
  fi
  sudo -u "$me" XDG_RUNTIME_DIR="/run/user/$(id -u "$me")" \
    systemctl --user restart flamingo-agent 2>/dev/null && echo "Download helper: restarted with it."
fi

echo
echo "Done. The first time, run: sudo flamingo-redeploy  (the server needs the new folder mounted)."
