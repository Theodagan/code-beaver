#!/usr/bin/env bash
# Code Beaver installer: installs the OpenCode plugin, the Orca plugin, or both.
#
# One command (no npm token needed — downloads the public release tarballs):
#   curl -fsSL https://raw.githubusercontent.com/Theodagan/code-beaver/main/install.sh | bash
#
# Flags (non-interactive when any flag is given):
#   --opencode        install the OpenCode plugin
#   --orca            install the Orca plugin
#   --both            install both
#   --agents / --no-agents   install (or skip) the Sherlock/debug/hound agent definitions
#   --version vX.Y.Z  release to install (default: latest)
#   --scope global|project   where to write the OpenCode configuration
#   -y, --non-interactive    never prompt; use defaults
#
# Both plugins share one daemon, installed in $CODE_BEAVER_HOME/bin/code-beaver, so OpenCode and
# Orca see the same findings.
#
# Environment overrides: CODE_BEAVER_HOME (install root), CODE_BEAVER_VERSION,
# CODE_BEAVER_ASSET_DIR (read release tarballs from this folder instead of GitHub; for testing).
set -euo pipefail

REPO="Theodagan/code-beaver"
CODE_BEAVER_HOME="${CODE_BEAVER_HOME:-$HOME/.code-beaver}"
VERSION="${CODE_BEAVER_VERSION:-}"
WANT_OPENCODE=0
WANT_ORCA=0
AGENTS=""
SCOPE=""
ASSUME_YES=0

usage() { sed -n '2,24p' "$0"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --opencode) WANT_OPENCODE=1 ;;
    --orca) WANT_ORCA=1 ;;
    --both) WANT_OPENCODE=1; WANT_ORCA=1 ;;
    --agents) AGENTS=yes ;;
    --no-agents) AGENTS=no ;;
    --version) VERSION="${2:-}"; shift ;;
    --scope) SCOPE="${2:-}"; shift ;;
    -y|--non-interactive) ASSUME_YES=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
  shift
done

# Interactive prompts are possible even under `curl | bash`: the script's stdin
# is the pipe there, so re-attach it to the terminal when one is available.
if [ ! -t 0 ] && [ -t 1 ] && [ -e /dev/tty ]; then
  exec < /dev/tty
fi

# One private scratch folder per run, removed however the run ends. (BSD mktemp only randomizes
# trailing X's, so suffixed templates like name.XXXXXX.tgz are fixed names that collide.)
WORK="$(mktemp -d "${TMPDIR:-/tmp}/code-beaver-install.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

log()  { printf '\033[1;36m==\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31mxx\033[0m %s\n' "$*" >&2; exit 1; }

ask() { # ask "Question?" default  -> echoes the chosen value
  q="$1"; def="$2"
  if [ "$ASSUME_YES" = 1 ] || [ ! -t 0 ]; then printf '%s' "$def"; return; fi
  printf '%s [%s] ' "$q" "$def"
  read -r ans
  printf '%s' "${ans:-$def}"
}

# --- resolve version ----------------------------------------------------------
if [ -z "$VERSION" ] && [ -n "${CODE_BEAVER_ASSET_DIR:-}" ]; then
  die "CODE_BEAVER_ASSET_DIR needs --version"
fi
if [ -z "$VERSION" ]; then
  log "Resolving the latest release"
  VERSION="$(curl -fsSL -o /dev/null -w '%{url_effective}' "https://github.com/$REPO/releases/latest" | sed -E 's#.*/tag/##')" \
    || die "Could not resolve the latest release; pass --version vX.Y.Z"
fi
case "$VERSION" in v*) ;; *) VERSION="v$VERSION" ;; esac
log "Code Beaver installer ($VERSION)"

fetch_asset() { # fetch_asset <asset-name> <destination-file> [required-entry]
  if [ -n "${CODE_BEAVER_ASSET_DIR:-}" ]; then
    cp "$CODE_BEAVER_ASSET_DIR/$1" "$2" 2>/dev/null || die "Missing $1 in $CODE_BEAVER_ASSET_DIR"
    tar -tzf "$2" 2>/dev/null | grep -qF "${3:-package/}" || die "Invalid $1 in $CODE_BEAVER_ASSET_DIR"
    return 0
  fi
  local url="https://github.com/$REPO/releases/download/$VERSION/$1"
  local attempt
  for attempt in 1 2 3; do
    curl -fSL --retry 3 -o "$2" "$url" || { sleep 3; continue; }
    # Newly created releases can briefly serve a placeholder page instead of
    # the asset; verify the payload is a tar.gz carrying the expected file.
    if tar -tzf "$2" 2>/dev/null | grep -qF "${3:-package/}"; then return 0; fi
    sleep 3
  done
  die "Could not download a valid $1 (release $VERSION)"
}

# --- choose what to install ---------------------------------------------------
if [ "$WANT_OPENCODE" = 0 ] && [ "$WANT_ORCA" = 0 ]; then
  if [ -t 0 ]; then
    echo
    echo "What should be installed?"
    echo "  1) OpenCode plugin"
    echo "  2) Orca plugin"
    echo "  3) Both"
    choice="$(ask "Choose [1-3]" "3")"
    case "$choice" in
      1) WANT_OPENCODE=1 ;;
      2) WANT_ORCA=1 ;;
      *) WANT_OPENCODE=1; WANT_ORCA=1 ;;
    esac
  else
    # Non-interactive default: whatever hosts are present.
    command -v opencode >/dev/null 2>&1 && WANT_OPENCODE=1
    command -v orca     >/dev/null 2>&1 && WANT_ORCA=1
    [ "$WANT_OPENCODE" = 0 ] && [ "$WANT_ORCA" = 0 ] && WANT_OPENCODE=1
  fi
fi

# ============================================================================
# Shared daemon: one binary both plugins start, so they share one findings pool
# ============================================================================
DAEMON="$CODE_BEAVER_HOME/bin/code-beaver"
install_daemon() {
  local os arch
  case "$(uname -s)" in
    Darwin) os=darwin ;;
    Linux)  os=linux ;;
    *) die "Unsupported OS for the Code Beaver daemon: $(uname -s)" ;;
  esac
  case "$(uname -m)" in
    x86_64|amd64)        arch=x64 ;;
    arm64|aarch64)       arch=arm64 ;;
    *) die "Unsupported architecture: $(uname -m)" ;;
  esac
  local platform="$os-$arch" tgz="$WORK/daemon.tgz"
  log "Installing the shared $platform daemon"
  fetch_asset "theodagan-code-beaver-orca-$platform-${VERSION#v}.tgz" "$tgz" "package/bin/code-beaver"
  mkdir -p "$WORK/daemon" "$CODE_BEAVER_HOME/bin"
  tar -xzf "$tgz" -C "$WORK/daemon" --strip-components=1
  # Copy beside the target, then rename: a running daemon keeps its own file, never a half-written one.
  cp "$WORK/daemon/bin/code-beaver" "$DAEMON.new"
  chmod +x "$DAEMON.new"
  mv -f "$DAEMON.new" "$DAEMON"
  log "Daemon installed in $DAEMON"
}

# A daemon that is already running keeps serving its old binary. Stop it once everything is in
# place; the plugins reconnect and start the installed one.
restart_daemon() {
  # `stop` never starts a daemon; it prints "stopped" only when one was running.
  if [ "$("$DAEMON" stop 2>/dev/null </dev/null)" = "stopped" ]; then
    log "Stopped the running daemon; OpenCode and Orca restart it from $DAEMON on their next request"
  fi
}

# ============================================================================
# OpenCode plugin
# ============================================================================
install_opencode() {
  log "Installing the OpenCode plugin"
  local dest="$CODE_BEAVER_HOME/opencode"
  mkdir -p "$dest"

  local tgz="$WORK/opencode.tgz"
  fetch_asset "theodagan-code-beaver-opencode-${VERSION#v}.tgz" "$tgz"
  tar -xzf "$tgz" -C "$dest" --strip-components=1
  rm -f "$tgz"

  # Runtime dependencies (@opencode/plugin, @opentui/*, …) are public npm packages.
  if command -v bun >/dev/null 2>&1; then
    (cd "$dest" && bun install --production --silent) || warn "bun install failed; run it in $dest"
  elif command -v npm >/dev/null 2>&1; then
    (cd "$dest" && npm install --omit=dev --no-audit --no-fund --silent) || warn "npm install failed; run it in $dest"
  else
    warn "Neither bun nor npm found; install dependencies later: cd $dest && npm install --omit=dev"
  fi

  # Where does the OpenCode configuration live?
  local xdg="${XDG_CONFIG_HOME:-$HOME/.config}"
  local global_cfg=""
  for f in "$xdg/opencode/opencode.json" "$xdg/opencode/opencode.jsonc"; do
    [ -f "$f" ] && global_cfg="$f" && break
  done
  local cfg
  if [ "$SCOPE" = "project" ]; then
    cfg="./opencode.json"
  elif [ "$SCOPE" = "global" ]; then
    cfg="${global_cfg:-$xdg/opencode/opencode.json}"
  elif [ -t 0 ]; then
    echo
    echo "Where should the plugin be configured?"
    echo "  1) This project (./opencode.json)"
    echo "  2) Global ($xdg/opencode/opencode.json)"
    local sc; sc="$(ask "Choose [1-2]" "1")"
    [ "$sc" = "2" ] && cfg="${global_cfg:-$xdg/opencode/opencode.json}" || cfg="./opencode.json"
  else
    # Default: this project if it already has a config, otherwise global.
    [ -f ./opencode.json ] && cfg="./opencode.json" || cfg="$xdg/opencode/opencode.json"
  fi

  local pkg_path="$dest" instr="$dest/instructions/code-beaver-resolution.md"
  mkdir -p "$(dirname "$cfg")"
  [ -f "$cfg" ] && cp "$cfg" "$cfg.code-beaver-backup"

  command -v node >/dev/null 2>&1 || die "node is required to update $cfg (or add the entries by hand)"
  # The TUI half (sidebar, panel, chat cards) loads only from the global terminal config.
  local cli_cfg="$xdg/opencode/cli.json"
  mkdir -p "$(dirname "$cli_cfg")"
  [ -f "$cli_cfg" ] && cp "$cli_cfg" "$cli_cfg.code-beaver-backup"

  if ! node "$dest/scripts/install-patch-config.mjs" "$cfg" "$pkg_path" "$instr" "$cli_cfg"; then
    warn "Could not patch the configuration automatically; add these entries by hand (comments preserved):"
    echo "  $cfg:"
    echo "    instructions: [\"$instr\"]"
    echo "    plugins: [\"$pkg_path\"]"
    echo "  $cli_cfg:"
    echo "    plugins: [\"$pkg_path\"]"
  fi

  if [ "$AGENTS" = "yes" ] || { [ -z "$AGENTS" ] && [ "$(ask "Install Sherlock/debug/hound agent definitions? [Yn]" "Y")" != "n" ]; }; then
    (cd "$dest" && node scripts/install-agents.mjs) || warn "agents:install failed; run it in $dest"
  fi

  log "OpenCode plugin installed in $dest"
  echo "   Restart OpenCode to load it. It shares findings with Orca through $DAEMON."
}

# ============================================================================
# Orca plugin
# ============================================================================
install_orca() {
  log "Installing the Orca plugin"
  local dest="$CODE_BEAVER_HOME/orca"
  mkdir -p "$dest"

  local tgz="$WORK/orca.tgz"
  fetch_asset "theodagan-code-beaver-orca-${VERSION#v}.tgz" "$tgz"
  tar -xzf "$tgz" -C "$dest" --strip-components=1
  rm -f "$tgz"
  # Earlier installs kept a private daemon copy here; the plugin now uses the shared one.
  rm -f "$dest/bin/code-beaver"
  rmdir "$dest/bin" 2>/dev/null || true

  log "Plugin installed in $dest"
  if command -v orca >/dev/null 2>&1; then
    echo "   Registering with Orca (it will print a permission fingerprint):"
    orca plugin install "$dest" || true
    echo "   If Orca asked for approval, rerun:"
    echo "     orca plugin install $dest --approve <fingerprint>"
  else
    warn "The orca CLI was not found on PATH; register the plugin later:"
    echo "     orca plugin install $dest"
  fi
}

# ============================================================================
# Run
# ============================================================================
install_daemon
[ "$WANT_OPENCODE" = 1 ] && install_opencode
[ "$WANT_ORCA" = 1 ] && install_orca
restart_daemon

echo
log "Done ($VERSION). Findings, reviews and fixes now survive the chat. 🦫"
