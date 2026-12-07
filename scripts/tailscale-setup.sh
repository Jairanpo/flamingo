#!/usr/bin/env bash
# Puts Flamingo on your tailnet at https://<this-computer>.<tailnet>.ts.net:
# real HTTPS, reachable from your own devices only, never the open internet.
#   sudo scripts/tailscale-setup.sh
# Before the first run, install Tailscale and, in its admin console
# (https://login.tailscale.com/admin/dns), turn on MagicDNS and HTTPS
# Certificates. Safe to run again.
set -euo pipefail
root="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd)"
deploy="$root/deploy"
user="${SUDO_USER:?run it with sudo}"
home="$(getent passwd "$user" | cut -d: -f6)"
port=$(grep -s '^FLAMINGO_PORT=' "$deploy/.env" | cut -d= -f2- || true)
port=${port:-8420}

if ! command -v tailscale >/dev/null; then
  echo "Install Tailscale first:  curl -fsSL https://tailscale.com/install.sh | sh"
  exit 1
fi

# 1. This computer on your tailnet. The first time, it prints a link to
#    sign in with.
tailscale status >/dev/null 2>&1 || tailscale up

# 2. Its name there.
name=$(tailscale status --json | jq -r '.Self.DNSName // ""' | sed 's/\.$//')
if [ -z "$name" ]; then
  echo "No tailnet name: turn on MagicDNS at https://login.tailscale.com/admin/dns"
  exit 1
fi
url="https://$name"

# 3. HTTPS at that name, passed on to Flamingo. Tailnet only: this is
#    `serve`, not `funnel`, so nothing outside your devices can reach it.
if ! tailscale serve --bg --https=443 "http://127.0.0.1:$port"; then
  echo "Turn on HTTPS Certificates at https://login.tailscale.com/admin/dns," \
       "then run this again."
  exit 1
fi

# 4. Flamingo's own address: links it hands out (ClickUp) and secure
#    cookies follow it.
sudo -u "$user" sed -i -E "s#^public_url: .*#public_url: \"$url\"#" "$deploy/server.yaml"

# 5. This computer's helper takes requests from the page at the new address.
agent="$home/.config/flamingo/agent.yaml"
if [ -f "$agent" ] && ! grep -qF "\"$url\"" "$agent"; then
  if grep -q '^page_origins:' "$agent"; then
    sudo -u "$user" sed -i "/^page_origins:/a\\  - \"$url\"" "$agent"
  else
    printf 'page_origins:\n  - "%s"\n' "$url" | sudo -u "$user" tee -a "$agent" >/dev/null
  fi
  uid=$(id -u "$user")
  sudo -u "$user" XDG_RUNTIME_DIR="/run/user/$uid" \
    systemctl --user restart flamingo-agent.service \
    || echo "Restart the helper yourself:  systemctl --user restart flamingo-agent"
fi

# 6. Restart Flamingo with the new address, listening on this computer only.
"$root/scripts/redeploy.sh"
echo
echo "Flamingo is at $url"
echo "On another device: install Tailscale, sign in with the same account, open that address."
