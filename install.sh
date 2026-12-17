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
# Environment overrides: CODE_BEAVER_HOME (install root), CODE_BEAVER_VERSION.
set -euo pipefail

REPO="Theodagan/code-beaver"
CODE_BEAVER_HOME="${CODE_BEAVER_HOME:-$HOME/.code-beaver}"
VERSION="${CODE_BEAVER_VERSION:-}"
WANT_OPENCODE=0
WANT_ORCA=0
AGENTS=""
SCOPE=""
ASSUME_YES=0

usage() { sed -n '2,20p' "$0"; }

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
if [ -z "$VERSION" ]; then
  log "Resolving the latest release"
  VERSION="$(curl -fsSL -o /dev/null -w '%{url_effective}' "https://github.com/$REPO/releases/latest" | sed -E 's#.*/tag/##')" \
    || die "Could not resolve the latest release; pass --version vX.Y.Z"
fi
case "$VERSION" in v*) ;; *) VERSION="v$VERSION" ;; esac
log "Code Beaver installer ($VERSION)"

fetch_asset() { # fetch_asset <asset-name> <destination-file> [required-entry]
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
# OpenCode plugin
# ============================================================================
install_opencode() {
  log "Installing the OpenCode plugin"
  local dest="$CODE_BEAVER_HOME/opencode"
  mkdir -p "$dest"

  local tgz; tgz="$(mktemp "${TMPDIR:-/tmp}/cb-opencode.XXXXXX.tgz")"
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
  node -e '
    const fs = require("fs");
    const [, file, pkgPath, instr] = process.argv;
    let cfg = {};
    if (fs.existsSync(file)) {
      try { cfg = JSON.parse(fs.readFileSync(file, "utf8")); }
      catch { console.error(`Could not parse ${file} (JSONC comments?); add these entries by hand:`); 
              console.error(`  instructions: ["${instr}"]`);
              console.error(`  plugins: [{ "package": "${pkgPath}", "options": { "daemon": false } }]`);
              process.exit(3); }
    } else { cfg = { "$schema": "https://opencode.ai/config.json" }; }
    cfg.instructions = Array.isArray(cfg.instructions) ? cfg.instructions : [];
    if (!cfg.instructions.includes(instr)) cfg.instructions.push(instr);
    cfg.plugins = Array.isArray(cfg.plugins) ? cfg.plugins : [];
    const obj = { package: pkgPath, options: { daemon: false } };
    let replaced = false;
    cfg.plugins = cfg.plugins.map((p) => {
      const name = typeof p === "string" ? p : p && p.package;
      if (typeof name === "string" && name.includes("code-beaver")) { replaced = true; return obj; }
      return p;
    });
    if (!replaced) cfg.plugins.push(obj);
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + "\n");
    console.log(`Updated ${file} (backup: ${file}.code-beaver-backup)`);
  ' "$cfg" "$pkg_path" "$instr" || warn "Configuration step skipped — see the messages above."

  if [ "$AGENTS" = "yes" ] || { [ -z "$AGENTS" ] && [ "$(ask "Install Sherlock/debug/hound agent definitions? [Yn]" "Y")" != "n" ]; }; then
    (cd "$dest" && node scripts/install-agents.mjs) || warn "agents:install failed; run it in $dest"
  fi

  log "OpenCode plugin installed in $dest"
  echo "   Restart OpenCode to load it. Standalone storage (daemon: false) needs no daemon."
}

# ============================================================================
# Orca plugin
# ============================================================================
install_orca() {
  log "Installing the Orca plugin"
  local dest="$CODE_BEAVER_HOME/orca"
  mkdir -p "$dest"

  local os arch
  case "$(uname -s)" in
    Darwin) os=darwin ;;
    Linux)  os=linux ;;
    *) die "Unsupported OS for the bundled daemon: $(uname -s)" ;;
  esac
  case "$(uname -m)" in
    x86_64|amd64)        arch=x64 ;;
    arm64|aarch64)       arch=arm64 ;;
    *) die "Unsupported architecture: $(uname -m)" ;;
  esac
  local platform="$os-$arch"

  local tgz
  tgz="$(mktemp "${TMPDIR:-/tmp}/cb-orca.XXXXXX.tgz")"
  fetch_asset "theodagan-code-beaver-orca-${VERSION#v}.tgz" "$tgz"
  tar -xzf "$tgz" -C "$dest" --strip-components=1
  rm -f "$tgz"

  tgz="$(mktemp "${TMPDIR:-/tmp}/cb-orca-bin.XXXXXX.tgz")"
  fetch_asset "theodagan-code-beaver-orca-$platform-${VERSION#v}.tgz" "$tgz" "package/bin/code-beaver"
  tar -xzf "$tgz" -C "$dest" --strip-components=1
  rm -f "$tgz"
  chmod +x "$dest/bin/code-beaver"

  log "Plugin and $platform daemon installed in $dest"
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
[ "$WANT_OPENCODE" = 1 ] && install_opencode
[ "$WANT_ORCA" = 1 ] && install_orca

echo
log "Done ($VERSION). Findings, reviews and fixes now survive the chat. 🦫"
