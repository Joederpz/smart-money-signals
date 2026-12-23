#!/usr/bin/env bash
# Sniper bot: one-command setup for a small Debian or Ubuntu server, such as
# an Oracle Cloud Always Free VM or a Google Cloud e2-micro (see deploy/README.md).
#
#   curl -fsSL https://raw.githubusercontent.com/Joederpz/smart-money-signals/main/packages/sniper-bot/deploy/setup.sh -o setup.sh
#   bash setup.sh
#
# What it does, in order:
#   1. adds 1 GB of swap if the machine has under 2 GB of memory (the build needs it)
#   2. installs git and friends from apt, and Node.js 22 from nodejs.org
#      (the download is checked against nodejs.org's SHA-256 list)
#   3. clones or updates the repo in ~/smart-money-signals and builds the bot
#   4. creates packages/sniper-bot/.env from .env.example if there isn't one,
#      with the dashboard on and a random dashboard password
#   5. installs Tailscale (unless --no-tailscale) and asks you to sign in, so
#      only your own devices can open the dashboard
#   6. installs a systemd service that starts the bot on boot, restarts it if
#      it crashes, and always runs it in SIM mode: the service sets LIVE=false,
#      which .env can't override
#
# Run it again any time to update the bot to the latest code; your .env and
# data are kept. It never asks for or stores a wallet key.
#
# Options:
#   --no-tailscale                 skip Tailscale (dashboard on this server only)
#   --tailscale-authkey-file PATH  join Tailscale with an auth key read from PATH
#                                  instead of a sign-in link (the file is deleted after)
# Environment:
#   SNIPER_DASHBOARD_PASSWORD      dashboard password to use when .env has none
#                                  (12+ characters); otherwise a random one is made

set -euo pipefail

REPO_URL="https://github.com/Joederpz/smart-money-signals.git"
APP_DIR="${APP_DIR:-$HOME/smart-money-signals}"
BOT_DIR="$APP_DIR/packages/sniper-bot"
SDK_DIR="$APP_DIR/packages/sdk"
SERVICE="sniper-bot"
NODE_MAJOR=22
DASH_PORT_DEFAULT=8787
USE_TAILSCALE=1
TS_AUTHKEY_FILE=""
TS_HOSTNAME="sniper-bot"

say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m%s\033[0m\n' "$*" >&2; }
die() { printf '\033[1;31m%s\033[0m\n' "$*" >&2; exit 1; }

# Set KEY=VALUE in an env file: replace an existing KEY= line, or append one.
set_env() {
  local file="$1" key="$2" value="$3" tmp
  tmp="$(mktemp)"
  awk -v k="$key" -v v="$value" '
    BEGIN { done = 0 }
    $0 ~ "^[[:space:]]*" k "[[:space:]]*=" { if (!done) { print k "=" v; done = 1 }; next }
    { print }
    END { if (!done) print k "=" v }
  ' "$file" >"$tmp"
  cat "$tmp" >"$file"
  rm -f "$tmp"
}

# The value of KEY in an env file (last one wins, quotes stripped), or empty.
get_env() {
  local file="$1" key="$2"
  awk -v k="$key" '
    $0 ~ "^[[:space:]]*" k "[[:space:]]*=" {
      sub("^[[:space:]]*" k "[[:space:]]*=[[:space:]]*", ""); sub("[[:space:]]+#.*$", "");
      gsub(/^["'\'']|["'\'']$/, ""); v = $0
    }
    END { print v }
  ' "$file"
}

# True when an env file asks for live trading.
wants_live() {
  local v
  v="$(get_env "$1" LIVE | tr '[:upper:]' '[:lower:]')"
  [ "$v" = "true" ]
}

# The dashboard password to write into a new .env: the one given in
# SNIPER_DASHBOARD_PASSWORD (checked), or a random one.
pick_dashboard_password() {
  local given="${SNIPER_DASHBOARD_PASSWORD:-}"
  if [ -n "$given" ]; then
    [ "${#given}" -ge 12 ] || die "SNIPER_DASHBOARD_PASSWORD must be at least 12 characters."
    case "$given" in
      *[[:space:]]* | *\#* | *\"* | *\'* | *\\*) die "SNIPER_DASHBOARD_PASSWORD can't contain spaces, quotes, # or backslashes." ;;
    esac
    printf '%s' "$given"
  else
    openssl rand -base64 18 | tr -d '/+=' | cut -c1-20
  fi
}

# Let Tailscale traffic reach the dashboard port when the image ships a
# restrictive iptables INPUT chain (Oracle's Ubuntu images do). Only the
# tailscale0 interface is opened; nothing changes for the public internet.
open_dashboard_on_tailscale() {
  local port="$1"
  command -v iptables >/dev/null 2>&1 || return 0
  if ! sudo iptables -C INPUT -i tailscale0 -p tcp --dport "$port" -j ACCEPT 2>/dev/null; then
    sudo iptables -I INPUT 1 -i tailscale0 -p tcp --dport "$port" -j ACCEPT
    echo "Allowed port $port on the Tailscale interface only."
  fi
  if command -v netfilter-persistent >/dev/null 2>&1; then
    sudo netfilter-persistent save >/dev/null 2>&1 || true
  fi
}

# The systemd unit, for a given user, bot folder and node binary.
render_unit() {
  local user="$1" dir="$2" node="$3" ts="$4"
  local after="network-online.target"
  local wait_ts=""
  if [ "$ts" = "1" ]; then
    after="network-online.target tailscaled.service"
    # Give Tailscale up to a minute to get its address, so the dashboard can bind to it
    wait_ts="ExecStartPre=/bin/sh -c 'for i in \$\$(seq 1 30); do tailscale ip -4 >/dev/null 2>&1 && exit 0; sleep 2; done; exit 0'"
  fi
  cat <<UNIT
[Unit]
Description=Sniper bot (SIM mode)
Wants=network-online.target
After=$after

[Service]
Type=simple
User=$user
WorkingDirectory=$dir
# Always simulation: an environment variable set here wins over .env
Environment=LIVE=false
Environment=NODE_ENV=production
$wait_ts
ExecStart=$node dist/index.js
Restart=always
RestartSec=15
# The bot finishes its current tick and saves on SIGINT
KillSignal=SIGINT
TimeoutStopSec=90
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=full

[Install]
WantedBy=multi-user.target
UNIT
}

node_ok() {
  command -v node >/dev/null 2>&1 || return 1
  local major
  major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  [ "$major" -ge "$NODE_MAJOR" ]
}

install_node() {
  local arch tarball base tmp
  case "$(uname -m)" in
    x86_64) arch="x64" ;;
    aarch64 | arm64) arch="arm64" ;;
    *) die "This machine's CPU ($(uname -m)) isn't one this script knows. Install Node.js $NODE_MAJOR yourself and run it again." ;;
  esac
  base="https://nodejs.org/dist/latest-v${NODE_MAJOR}.x"
  tmp="$(mktemp -d)"
  curl -fsSL "$base/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
  tarball="$(grep -E " node-v${NODE_MAJOR}\.[0-9]+\.[0-9]+-linux-${arch}\.tar\.xz$" "$tmp/SHASUMS256.txt" | awk '{print $2}' | head -n1)"
  [ -n "$tarball" ] || die "Couldn't find a Node.js $NODE_MAJOR download for linux-$arch."
  curl -fsSL "$base/$tarball" -o "$tmp/$tarball"
  (cd "$tmp" && grep " $tarball\$" SHASUMS256.txt | sha256sum -c -) || die "The Node.js download didn't match its checksum; stopping."
  sudo rm -rf "/usr/local/lib/nodejs-v${NODE_MAJOR}"
  sudo mkdir -p "/usr/local/lib/nodejs-v${NODE_MAJOR}"
  sudo tar -xJf "$tmp/$tarball" -C "/usr/local/lib/nodejs-v${NODE_MAJOR}" --strip-components=1
  for b in node npm npx; do sudo ln -sf "/usr/local/lib/nodejs-v${NODE_MAJOR}/bin/$b" "/usr/local/bin/$b"; done
  rm -rf "$tmp"
  hash -r
}

install_tailscale() {
  # Tailscale's own apt repository, as its install page gives it
  # shellcheck disable=SC1091
  . /etc/os-release
  local id="$ID" codename="${VERSION_CODENAME:-}"
  [ -n "$codename" ] || die "Couldn't tell which $id release this is; install Tailscale from tailscale.com/download and run this again with --no-tailscale."
  sudo mkdir -p --mode=0755 /usr/share/keyrings
  curl -fsSL "https://pkgs.tailscale.com/stable/${id}/${codename}.noarmor.gpg" | sudo tee /usr/share/keyrings/tailscale-archive-keyring.gpg >/dev/null
  curl -fsSL "https://pkgs.tailscale.com/stable/${id}/${codename}.tailscale-keyring.list" | sudo tee /etc/apt/sources.list.d/tailscale.list >/dev/null
  sudo apt-get -o DPkg::Lock::Timeout=600 update -qq
  sudo apt-get -o DPkg::Lock::Timeout=600 install -y -qq tailscale
}

main() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --no-tailscale) USE_TAILSCALE=0 ;;
      --tailscale-authkey-file)
        [ $# -ge 2 ] || die "--tailscale-authkey-file needs a path."
        TS_AUTHKEY_FILE="$2"
        shift
        ;;
      -h | --help) sed -n '2,33p' "$0"; exit 0 ;;
      *) die "Unknown option: $1 (try --help)" ;;
    esac
    shift
  done
  if [ -n "$TS_AUTHKEY_FILE" ]; then
    [ "$USE_TAILSCALE" = 1 ] || die "--tailscale-authkey-file and --no-tailscale don't go together."
    [ -s "$TS_AUTHKEY_FILE" ] || die "The Tailscale auth key file $TS_AUTHKEY_FILE is missing or empty."
  fi

  [ "$(id -u)" -ne 0 ] || die "Run this as your normal user (it uses sudo where it needs to), not as root."
  command -v sudo >/dev/null || die "This needs sudo."
  [ -r /etc/os-release ] || die "This needs Debian or Ubuntu."
  # shellcheck disable=SC1091
  . /etc/os-release
  case "${ID:-}:${ID_LIKE:-}" in
    debian:* | ubuntu:* | *:*debian*) ;;
    *) die "This script is for Debian or Ubuntu (found ${PRETTY_NAME:-unknown})." ;;
  esac

  # Refuse to touch a setup that's been switched to live trading
  if [ -f "$BOT_DIR/.env" ] && wants_live "$BOT_DIR/.env"; then
    die "$BOT_DIR/.env has LIVE=true. This setup only runs the bot in simulation, so it stopped without changing anything."
  fi

  say "Swap (small free servers have 1 GB of memory; the build needs more)"
  local mem_kb
  mem_kb="$(awk '/MemTotal/ {print $2}' /proc/meminfo)"
  if [ "$mem_kb" -lt 2000000 ] && [ "$(swapon --show --noheadings | wc -l)" -eq 0 ]; then
    sudo fallocate -l 1G /swapfile || sudo dd if=/dev/zero of=/swapfile bs=1M count=1024 status=none
    sudo chmod 600 /swapfile
    sudo mkswap /swapfile >/dev/null
    sudo swapon /swapfile
    grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
    echo "Added 1 GB of swap."
  else
    echo "Not needed."
  fi

  say "System packages"
  sudo apt-get -o DPkg::Lock::Timeout=600 update -qq
  sudo apt-get -o DPkg::Lock::Timeout=600 install -y -qq git curl ca-certificates xz-utils openssl >/dev/null

  say "Node.js $NODE_MAJOR"
  if node_ok; then
    echo "Already installed: $(node -v)"
  else
    install_node
    echo "Installed $(node -v)"
  fi
  local node_bin
  node_bin="$(command -v node)"

  say "Bot code"
  if [ -d "$APP_DIR/.git" ]; then
    git -C "$APP_DIR" pull --ff-only
  else
    git clone --depth 1 "$REPO_URL" "$APP_DIR"
  fi

  say "Building the SDK the bot uses"
  (cd "$SDK_DIR" && npm install --no-audit --no-fund --loglevel=error && npm run build --silent)

  say "Building the bot (sim needs no optional packages)"
  (cd "$BOT_DIR" && npm install --omit=optional --no-audit --no-fund --loglevel=error && npm run build --silent)

  say "Settings (.env)"
  local env_file="$BOT_DIR/.env" new_env=0
  if [ ! -f "$env_file" ]; then
    cp "$BOT_DIR/.env.example" "$env_file"
    new_env=1
  fi
  chmod 600 "$env_file"
  set_env "$env_file" LIVE false
  set_env "$env_file" DASHBOARD true
  if [ -z "$(get_env "$env_file" DASHBOARD_PASSWORD)" ]; then
    set_env "$env_file" DASHBOARD_PASSWORD "$(pick_dashboard_password)"
  fi
  [ -n "$(get_env "$env_file" DASHBOARD_PORT)" ] || set_env "$env_file" DASHBOARD_PORT "$DASH_PORT_DEFAULT"
  [ "$new_env" = 1 ] && echo "Created .env from .env.example." || echo "Kept your .env (made sure LIVE=false and the dashboard is on)."

  local dash_host="127.0.0.1" ts_name=""
  if [ "$USE_TAILSCALE" = 1 ]; then
    say "Tailscale (private access from your phone)"
    command -v tailscale >/dev/null || install_tailscale
    if ! sudo tailscale status >/dev/null 2>&1; then
      if [ -n "$TS_AUTHKEY_FILE" ]; then
        echo "Joining your Tailscale network with the auth key."
        sudo tailscale up --auth-key="file:$TS_AUTHKEY_FILE" --hostname="$TS_HOSTNAME"
      else
        echo "Open the link below on your phone or computer and sign in to Tailscale to add this server to your devices:"
        sudo tailscale up --hostname="$TS_HOSTNAME"
      fi
    fi
    if [ -n "$TS_AUTHKEY_FILE" ]; then
      # The key has done its job; don't leave it lying around
      shred -u "$TS_AUTHKEY_FILE" 2>/dev/null || rm -f "$TS_AUTHKEY_FILE"
    fi
    dash_host="$(tailscale ip -4 | head -n1)"
    ts_name="$(tailscale status --json 2>/dev/null | awk -F'"' '/"DNSName"/ {print $4; exit}' | sed 's/\.$//')"
    [ -n "$dash_host" ] || die "Tailscale didn't give this server an address; run 'sudo tailscale up' and then this script again."
  fi
  set_env "$env_file" DASHBOARD_HOST "$dash_host"
  [ "$USE_TAILSCALE" = 1 ] && open_dashboard_on_tailscale "$(get_env "$env_file" DASHBOARD_PORT)"

  say "Service (starts on boot, restarts on crash, always SIM)"
  render_unit "$(id -un)" "$BOT_DIR" "$node_bin" "$USE_TAILSCALE" | sudo tee "/etc/systemd/system/$SERVICE.service" >/dev/null
  sudo systemctl daemon-reload
  sudo systemctl enable "$SERVICE" >/dev/null 2>&1
  sudo systemctl restart "$SERVICE"
  sleep 8
  if ! systemctl is-active --quiet "$SERVICE"; then
    sudo journalctl -u "$SERVICE" -n 30 --no-pager || true
    die "The bot didn't stay running; the last log lines are above."
  fi
  sudo journalctl -u "$SERVICE" -n 12 --no-pager --output=cat || true

  local port pass
  port="$(get_env "$env_file" DASHBOARD_PORT)"
  pass="$(get_env "$env_file" DASHBOARD_PASSWORD)"
  say "Done. The bot is running in SIM mode."
  if [ "$USE_TAILSCALE" = 1 ]; then
    echo "Dashboard (open on a device signed in to the same Tailscale account):"
    [ -n "$ts_name" ] && echo "  http://$ts_name:$port/"
    echo "  http://$dash_host:$port/"
  else
    echo "Dashboard: only on this server at http://127.0.0.1:$port/ (run again without --no-tailscale to open it from your phone)."
  fi
  echo "Password: $pass   (any user name; it's also in $env_file)"
  echo
  echo "Useful commands:"
  echo "  journalctl -u $SERVICE -f          # watch the log"
  echo "  sudo systemctl restart $SERVICE    # restart after editing .env"
  echo "  sudo systemctl stop $SERVICE       # stop it"
  echo "  bash setup.sh                      # update to the latest code"
}

# Tests can source this file for the helpers without running the setup
if [ "${SNIPER_SETUP_LIB_ONLY:-0}" != "1" ]; then
  main "$@"
fi
