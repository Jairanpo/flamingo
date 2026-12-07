#!/usr/bin/env bash
# Schedules scripts/backup-db.sh every Sunday at 03:00 with a systemd timer.
# If the PC is off then, it runs at the next start (Persistent=true).
#   sudo scripts/backup-timer.sh           schedule it
#   sudo scripts/backup-timer.sh remove    stop scheduling it
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "run it with sudo: sudo $0 ${1:-}" >&2
  exit 1
fi
script="$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/backup-db.sh"
owner=${SUDO_USER:?run it with sudo from your own account}
units=/etc/systemd/system

if [[ "${1:-}" == remove ]]; then
  systemctl disable --now flamingo-backup.timer 2>/dev/null || true
  rm -f "$units/flamingo-backup.timer" "$units/flamingo-backup.service"
  systemctl daemon-reload
  echo "weekly backup removed (saved copies are kept)"
  exit 0
fi

cat > "$units/flamingo-backup.service" <<EOF
[Unit]
Description=Back up Flamingo's database
Requires=docker.service
After=docker.service

[Service]
Type=oneshot
Environment=FLAMINGO_BACKUP_OWNER=$owner
ExecStart=$script
EOF

cat > "$units/flamingo-backup.timer" <<EOF
[Unit]
Description=Back up Flamingo's database every week

[Timer]
OnCalendar=Sun 03:00
Persistent=true
RandomizedDelaySec=10min

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now flamingo-backup.timer
echo "weekly backup scheduled; first copy now:"
systemctl start flamingo-backup.service
journalctl -u flamingo-backup.service -n 3 --no-pager -o cat
systemctl list-timers flamingo-backup.timer --no-pager
