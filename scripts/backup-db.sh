#!/usr/bin/env bash
# Saves a copy of Flamingo's database (pg_dump's compressed custom format)
# and keeps the newest few. Docker needs root:  sudo scripts/backup-db.sh
# The weekly timer (scripts/backup-timer.sh) runs this same script.
#   FLAMINGO_BACKUP_DIR    where copies go   (default ~/Backups/flamingo)
#   FLAMINGO_BACKUP_KEEP   how many to keep  (default 8: two months of weeks)
#   FLAMINGO_BACKUP_OWNER  who owns them     (default the sudo user)
set -euo pipefail
deploy="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/../deploy" && pwd)"
owner=${FLAMINGO_BACKUP_OWNER:-${SUDO_USER:-$(id -un)}}
home=$(getent passwd "$owner" | cut -d: -f6)
dir=${FLAMINGO_BACKUP_DIR:-$home/Backups/flamingo}
keep=${FLAMINGO_BACKUP_KEEP:-8}

# Owner-only: the copy holds password hashes and sealed ClickUp tokens.
install -d -m 700 -o "$owner" -g "$(id -gn "$owner")" "$dir"
out="$dir/flamingo-$(date +%Y-%m-%d-%H%M).dump"

cd "$deploy"
# Written to a temporary name first, so a failed dump never looks finished.
docker compose exec -T db pg_dump -U flamingo -d flamingo -Fc > "$out.part"
# A real dump is never tiny; an empty file means the dump failed quietly.
if [[ $(stat -c %s "$out.part") -lt 1024 ]]; then
  rm -f "$out.part"
  echo "backup failed: the dump came out empty" >&2
  exit 1
fi
mv "$out.part" "$out"
chown "$owner": "$out"
chmod 600 "$out"
echo "saved $out ($(du -h "$out" | cut -f1))"

# Keep the newest $keep, remove older ones.
ls -1t "$dir"/flamingo-*.dump | tail -n +"$((keep + 1))" | while read -r old; do
  rm -f "$old" && echo "removed old $(basename "$old")"
done
