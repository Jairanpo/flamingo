#!/usr/bin/env bash
# Puts Flamingo's scripts on every shell's PATH as flamingo-<name>
# (links in /usr/local/bin back to this repo, so edits here apply at once).
#   sudo scripts/link-scripts.sh          add the links
#   sudo scripts/link-scripts.sh remove   take them away
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "run it with sudo: sudo $0 ${1:-}" >&2
  exit 1
fi
here="$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")"
bin=/usr/local/bin

for f in "$here"/*.sh; do
  name="flamingo-$(basename "$f" .sh)"
  name="${name%-mode}"                 # away-mode.sh → flamingo-away
  [[ "$name" == flamingo-link-scripts ]] && continue
  if [[ "${1:-}" == remove ]]; then
    [[ -L "$bin/$name" ]] && rm "$bin/$name" && echo "removed $name"
  else
    ln -sfn "$f" "$bin/$name" && echo "$name → $f"
  fi
done
