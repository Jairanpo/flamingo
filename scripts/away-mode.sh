#!/usr/bin/env bash
# Keeps this PC serving Flamingo while you are away: it never sleeps and
# runs on the low power profile. "off" puts things back when you return.
#   sudo scripts/away-mode.sh on|off
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "run it with sudo: sudo $0 ${1:-on}" >&2
  exit 1
fi
me=${SUDO_USER:?run it with sudo from your own account}
sleeps=(sleep.target suspend.target hibernate.target hybrid-sleep.target)

# The processor's own energy setting (AMD/Intel "EPP"): "power" favours
# saving energy. Pop's battery profile only exists on laptops.
epp() {
  local f n=0
  for f in /sys/devices/system/cpu/cpu*/cpufreq/energy_performance_preference; do
    [[ -w "$f" ]] && echo "$1" > "$f" && n=$((n + 1))
  done
  echo "processor energy setting: $1 on $n cores"
}

as_me() {
  sudo -u "$me" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$(id -u "$me")/bus" "$@"
}

# The case lights, through OpenRGB when it is installed: dim red while away,
# then back to how they were (saved as an OpenRGB profile).
rgb() {
  local home app
  home=$(getent passwd "$me" | cut -d: -f6)
  app=$(command -v openrgb || echo "$home/Applications/OpenRGB.AppImage")
  if [[ ! -x "$app" ]]; then echo "lights: OpenRGB not found, left as they are"; return; fi
  sudo -H -u "$me" timeout 120 "$app" "$@" >/dev/null 2>&1 || echo "lights: OpenRGB failed"
}

case "${1:-on}" in
  on)
    # Already away (run twice): keep the saved lights, not the red ones.
    away=$(systemctl is-enabled sleep.target 2>/dev/null || true)
    # Sleeping would take Flamingo offline; masking stops it at the login
    # screen too (after a power cut, nobody is there to log in).
    systemctl mask "${sleeps[@]}"
    as_me gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type 'nothing' || true
    epp power
    [[ "$away" == masked ]] || rgb --save-profile flamingo-before-away
    rgb --mode static --color 300000
    echo "lights: dim red"
    echo "Away mode on: no sleeping, low power profile."
    ;;
  off)
    systemctl unmask "${sleeps[@]}"
    as_me gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type 'suspend' || true
    epp balance_performance
    rgb --profile flamingo-before-away
    echo "lights: back as they were"
    echo "Away mode off: sleeping allowed again, balanced profile."
    ;;
  *) echo "usage: sudo $0 on|off" >&2; exit 1 ;;
esac

echo
for s in docker tailscaled; do printf '%-12s %s\n' "$s" "$(systemctl is-enabled "$s")"; done
printf '%-12s %s\n' "agent" "$(as_me systemctl --user is-enabled flamingo-agent || true)"
curl -fsS http://127.0.0.1:8430/healthz && echo
