#!/bin/bash
# Sniper bot: self-setup for a new cloud server, no SSH needed.
#
# Paste this whole file into Oracle Cloud's Create instance page:
#   Image and shape > Show advanced options > Management > Initialization script
# after filling in the two values just below. On its first boot the server
# installs the bot, runs it in SIM mode as a service, and joins your
# Tailscale network as "sniper-bot", so you can open the dashboard on your
# phone at http://sniper-bot:8787 (with Tailscale on).
#
# 1. TAILSCALE_AUTH_KEY: in the Tailscale admin console, Settings > Keys >
#    Generate auth key. Leave "Reusable" off (a one-off key is revoked after
#    this server uses it). Paste the key that starts with tskey-auth-.
# 2. DASHBOARD_PASSWORD: make one up, 12 or more characters, no spaces,
#    quotes, # or backslashes. You'll type it when the dashboard asks.

TAILSCALE_AUTH_KEY="PASTE-YOUR-TAILSCALE-KEY-HERE"
DASHBOARD_PASSWORD="PICK-A-PASSWORD-HERE"

# ─── nothing to change below ──────────────────────────────────────────────────

SETUP_URL="https://raw.githubusercontent.com/Joederpz/smart-money-signals/main/packages/sniper-bot/deploy/setup.sh"
LOG=/var/log/sniper-bot-setup.log

# Fail early, with a note in the log, if the two values weren't filled in.
check_values() {
  case "$TAILSCALE_AUTH_KEY" in
    tskey-*) ;;
    *) echo "TAILSCALE_AUTH_KEY wasn't filled in (it should start with tskey-)."; return 1 ;;
  esac
  case "$DASHBOARD_PASSWORD" in
    PICK-A-PASSWORD-HERE | "") echo "DASHBOARD_PASSWORD wasn't filled in."; return 1 ;;
  esac
  if [ "${#DASHBOARD_PASSWORD}" -lt 12 ]; then
    echo "DASHBOARD_PASSWORD must be at least 12 characters."
    return 1
  fi
  return 0
}

# The server's normal login user (ubuntu on Ubuntu images, opc on Oracle Linux).
main_user() {
  local u
  for u in ubuntu opc debian; do
    if id "$u" >/dev/null 2>&1; then
      echo "$u"
      return 0
    fi
  done
  getent passwd 1000 | cut -d: -f1
}

run() {
  set -euo pipefail
  exec >>"$LOG" 2>&1
  echo "=== sniper bot self-setup started $(date -u) ==="
  check_values || exit 1

  local user home keyfile
  user="$(main_user)"
  [ -n "$user" ] || { echo "Couldn't find the server's login user."; exit 1; }
  home="$(getent passwd "$user" | cut -d: -f6)"

  # Hand the key over in a file only that user can read; setup.sh deletes it.
  keyfile="$(mktemp /run/sniper-ts-key.XXXXXX)"
  printf '%s' "$TAILSCALE_AUTH_KEY" >"$keyfile"
  chown "$user" "$keyfile"
  chmod 600 "$keyfile"

  # Give the network a moment on first boot, then fetch the setup script.
  for i in 1 2 3 4 5 6 7 8 9 10; do
    if curl -fsSL "$SETUP_URL" -o "$home/setup.sh"; then break; fi
    echo "Couldn't download the setup script yet (try $i); waiting."
    sleep 15
  done
  [ -s "$home/setup.sh" ] || { echo "Gave up downloading the setup script."; exit 1; }
  chown "$user" "$home/setup.sh"

  sudo -u "$user" -H env SNIPER_DASHBOARD_PASSWORD="$DASHBOARD_PASSWORD" \
    bash "$home/setup.sh" --tailscale-authkey-file "$keyfile"
  echo "=== sniper bot self-setup finished $(date -u) ==="
}

if [ "${SNIPER_STARTUP_LIB_ONLY:-0}" != "1" ]; then
  run
fi
