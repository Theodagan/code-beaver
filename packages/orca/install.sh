#!/usr/bin/env bash
# Code Beaver installer: installs the OpenCode, Orca, Claude Code and Codex plugins, in any mix.
#
# One command (no npm token needed — downloads the public release tarballs):
#   curl -fsSL https://raw.githubusercontent.com/Theodagan/code-beaver/main/install.sh | bash
#
# Flags (non-interactive when any flag is given):
#   --opencode        install the OpenCode plugin
#   --orca            install the Orca plugin
#   --both            install the OpenCode and Orca plugins
#   --claude          install the Claude Code plugin (experimental)
#   --codex           install the Codex plugin (experimental)
#   --all             install all four, experimental ones included
#   --opencode-source release|npm   release (default): this release's tarball in
#                     $CODE_BEAVER_HOME/opencode, updated by rerunning the installer.
#                     npm: @theodagan/code-beaver-opencode@latest, which OpenCode keeps current
#                     itself; needs a GitHub token with read:packages in ~/.npmrc.
#   --orca-source catalog|folder    catalog (default): the Code Beaver catalog on GitHub, which
#                     Orca keeps current itself. folder: this release in $CODE_BEAVER_HOME/orca.
#   --approve-orca    approve the Orca catalog and plugin without asking
#   --version vX.Y.Z  release to install (default: latest)
#   --scope global|project   where to write the OpenCode configuration
#   -y, --non-interactive    never prompt; use defaults
#
# Without a host flag or a terminal to ask on, it installs for OpenCode and Orca, whichever is on
# PATH. Experimental plugins are only installed when you ask for them.
#
# Every plugin uses one daemon, $CODE_BEAVER_HOME/bin/code-beaver, so all hosts see the same
# findings. The OpenCode and Orca plugins also keep it at least at their own release; for Claude
# Code and Codex, rerun this installer to update it. Those two are experimental and come from the
# marketplace on this repository's dev branch, whatever --version says. The OpenCode plugin registers the
# Sherlock, debug and hound agents itself (--agents/--no-agents are accepted and ignored).
#
# Environment overrides: CODE_BEAVER_HOME (install root), CODE_BEAVER_VERSION,
# CODE_BEAVER_ASSET_DIR (read release tarballs from this folder instead of GitHub; for testing).
set -euo pipefail

REPO="Theodagan/code-beaver"
CODE_BEAVER_HOME="${CODE_BEAVER_HOME:-$HOME/.code-beaver}"
VERSION="${CODE_BEAVER_VERSION:-}"
WANT_OPENCODE=0
WANT_ORCA=0
WANT_CLAUDE=0
WANT_CODEX=0
SCOPE=""
ASSUME_YES=0
OPENCODE_SOURCE="release"
ORCA_SOURCE="catalog"
APPROVE_ORCA=0
ORCA_KEY="theodagan.code-beaver"
NPM_SPEC="@theodagan/code-beaver-opencode@latest"
EXPERIMENTAL_REF="dev"             # the branch that carries the Claude Code and Codex plugins
MARKETPLACE="code-beaver"          # its name in Claude Code and Codex
MARKET_KEY="code-beaver@$MARKETPLACE"

usage() { sed -n '2,/^set -euo/p' "$0" | sed '$d'; }

while [ $# -gt 0 ]; do
  case "$1" in
    --opencode) WANT_OPENCODE=1 ;;
    --orca) WANT_ORCA=1 ;;
    --claude) WANT_CLAUDE=1 ;;
    --codex) WANT_CODEX=1 ;;
    --both) WANT_OPENCODE=1; WANT_ORCA=1 ;;
    --all) WANT_OPENCODE=1; WANT_ORCA=1; WANT_CLAUDE=1; WANT_CODEX=1 ;;
    --agents|--no-agents) ;;
    --opencode-source) OPENCODE_SOURCE="${2:-}"; shift ;;
    --orca-source) ORCA_SOURCE="${2:-}"; shift ;;
    --approve-orca) APPROVE_ORCA=1 ;;
    --version) VERSION="${2:-}"; shift ;;
    --scope) SCOPE="${2:-}"; shift ;;
    -y|--non-interactive) ASSUME_YES=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
  shift
done
case "$OPENCODE_SOURCE" in release|npm) ;; *) echo "--opencode-source must be release or npm" >&2; exit 2 ;; esac
case "$ORCA_SOURCE" in catalog|folder) ;; *) echo "--orca-source must be catalog or folder" >&2; exit 2 ;; esac

# Interactive prompts are possible even under `curl | bash`: the script's stdin
# is the pipe there, so re-attach it to the terminal when one is available.
if [ ! -t 0 ] && [ -t 1 ] && [ -e /dev/tty ]; then
  exec < /dev/tty
fi

# One private scratch folder per run, removed however the run ends. (BSD mktemp only randomizes
# trailing X's, so suffixed templates like name.XXXXXX.tgz are fixed names that collide.)
WORK="$(mktemp -d "${TMPDIR:-/tmp}/code-beaver-install.XXXXXX")"
trap 'rm -rf "${WORK:?}"' EXIT

log()  { printf '\033[1;36m==\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31mxx\033[0m %s\n' "$*" >&2; exit 1; }

ask() { # ask "Question?" default  -> echoes the chosen value
  q="$1"; def="$2"
  if [ "$ASSUME_YES" = 1 ] || [ ! -t 0 ]; then printf '%s' "$def"; return; fi
  printf '%s [%s] ' "$q" "$def" >&2   # stdout is the answer: callers capture it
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
if [ "$WANT_OPENCODE$WANT_ORCA$WANT_CLAUDE$WANT_CODEX" = 0000 ]; then
  # Default, and the whole answer when nobody can be asked: the hosts present on PATH, without
  # the experimental plugins.
  found=""
  command -v opencode >/dev/null 2>&1 && found="$found 1"
  command -v orca     >/dev/null 2>&1 && found="$found 2"
  found="${found# }"
  if [ -t 0 ] && [ "$ASSUME_YES" = 0 ]; then
    echo
    echo "What should be installed?"
    echo "  1) OpenCode plugin"
    echo "  2) Orca plugin"
    echo "  3) Claude Code plugin (experimental)"
    echo "  4) Codex plugin (experimental)"
    echo "  5) All of them, experimental ones included"
  fi
  choice="$(ask "Choose one or more, such as 1 3" "${found:-1}")"
  for pick in $(printf '%s' "$choice" | tr ',' ' '); do
    case "$pick" in
      1) WANT_OPENCODE=1 ;;
      2) WANT_ORCA=1 ;;
      3) WANT_CLAUDE=1 ;;
      4) WANT_CODEX=1 ;;
      5) WANT_OPENCODE=1; WANT_ORCA=1; WANT_CLAUDE=1; WANT_CODEX=1 ;;
      *) die "Unknown choice: $pick (expected numbers from 1 to 5)" ;;
    esac
  done
  [ "$WANT_OPENCODE$WANT_ORCA$WANT_CLAUDE$WANT_CODEX" != 0000 ] || die "Nothing chosen"
fi

# ============================================================================
# Shared daemon: one binary every plugin starts, so they share one findings pool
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
    log "Stopped the running daemon; the plugins restart it from $DAEMON on their next request"
  fi
}

# ============================================================================
# OpenCode plugin
# ============================================================================
opencode_config_files() { # sets CFG (opencode.json) and CLI_CFG (global cli.json)
  local xdg="${XDG_CONFIG_HOME:-$HOME/.config}" global_cfg="" f
  for f in "$xdg/opencode/opencode.json" "$xdg/opencode/opencode.jsonc"; do
    [ -f "$f" ] && global_cfg="$f" && break
  done
  if [ "$SCOPE" = "project" ]; then
    CFG="./opencode.json"
  elif [ "$SCOPE" = "global" ]; then
    CFG="${global_cfg:-$xdg/opencode/opencode.json}"
  elif [ -t 0 ]; then
    echo
    echo "Where should the plugin be configured?"
    echo "  1) This project (./opencode.json)"
    echo "  2) Global ($xdg/opencode/opencode.json)"
    local sc; sc="$(ask "Choose [1-2]" "1")"
    [ "$sc" = "2" ] && CFG="${global_cfg:-$xdg/opencode/opencode.json}" || CFG="./opencode.json"
  else
    # Default: this project if it already has a config, otherwise global.
    [ -f ./opencode.json ] && CFG="./opencode.json" || CFG="$xdg/opencode/opencode.json"
  fi
  # The TUI half (sidebar, panel, chat cards) loads only from the global terminal config.
  CLI_CFG="$xdg/opencode/cli.json"
}

install_deps() { # install_deps <folder> [packages…]: runtime dependencies are public npm packages
  local dir="$1"; shift
  if command -v bun >/dev/null 2>&1; then
    if [ $# -gt 0 ]; then (cd "$dir" && bun add --silent "$@"); else (cd "$dir" && bun install --production --silent); fi
  elif command -v npm >/dev/null 2>&1; then
    (cd "$dir" && npm install --omit=dev --no-audit --no-fund --silent "$@")
  else
    return 1
  fi
}

# Points opencode.json and cli.json at the plugin (a folder or a package spec), keeping options.
patch_opencode_config() { # patch_opencode_config <patcher-script> <plugin>
  command -v node >/dev/null 2>&1 || die "node is required to update $CFG (or add the entries by hand)"
  mkdir -p "$(dirname "$CFG")" "$(dirname "$CLI_CFG")"
  [ -f "$CFG" ] && cp "$CFG" "$CFG.code-beaver-backup"
  [ -f "$CLI_CFG" ] && cp "$CLI_CFG" "$CLI_CFG.code-beaver-backup"
  if ! node "$1" "$CFG" "$2" "$CLI_CFG" "$CODE_BEAVER_HOME/opencode"; then
    warn "Could not patch the configuration automatically; add these entries by hand (comments preserved):"
    echo "  $CFG:"
    echo "    plugins: [\"$2\"]"
    echo "  $CLI_CFG:"
    echo "    plugins: [\"$2\"]"
    return 1
  fi
}

# Earlier installers linked Sherlock/debug/hound into the agents folder; the plugin registers
# them itself now, so links into this install are removed (a person's own files are kept).
remove_agent_links() {
  local xdg="${XDG_CONFIG_HOME:-$HOME/.config}" dir f
  for dir in "$xdg/opencode/agents" "$xdg/opencode/agent" ./.opencode/agents ./.opencode/agent; do
    for f in "$dir"/Sherlock.md "$dir"/debug.md "$dir"/hound.md; do
      [ -L "$f" ] || continue
      case "$(readlink "$f")" in
        "$CODE_BEAVER_HOME/opencode/agents/"*) rm -f "${f:?}" && echo "   removed the agent link $f (the plugin provides it)" ;;
      esac
    done
  done
}

install_opencode_release() {
  log "Installing the OpenCode plugin (release $VERSION)"
  local dest="${CODE_BEAVER_HOME:?}/opencode"
  mkdir -p "$dest"
  local tgz="$WORK/opencode.tgz"
  fetch_asset "theodagan-code-beaver-opencode-${VERSION#v}.tgz" "$tgz"
  tar -xzf "$tgz" -C "$dest" --strip-components=1
  install_deps "$dest" || warn "Could not install dependencies; run bun install (or npm install --omit=dev) in $dest"
  opencode_config_files
  patch_opencode_config "$dest/scripts/install-patch-config.mjs" "$dest" || true
  remove_agent_links
  log "OpenCode plugin installed in $dest"
  echo "   Restart OpenCode to load it. Rerun this installer to update."
}

install_opencode_npm() {
  log "Registering the OpenCode plugin from npm ($NPM_SPEC)"
  # GitHub Packages needs a token even for public packages; OpenCode installs with ~/.npmrc.
  local npmrc="$HOME/.npmrc"
  grep -Eqs '^[[:space:]]*@theodagan:registry[[:space:]]*=[[:space:]]*https://npm\.pkg\.github\.com/?[[:space:]]*$' "$npmrc" \
    && grep -Eqs '^[[:space:]]*//npm\.pkg\.github\.com/:_authToken[[:space:]]*=' "$npmrc" \
    || die "--opencode-source npm needs these lines in $npmrc (a classic GitHub token with read:packages):
     @theodagan:registry=https://npm.pkg.github.com
     //npm.pkg.github.com/:_authToken=<token>"
  # The patcher ships in the release tarball; on its own it only needs jsonc-parser.
  local tgz="$WORK/opencode.tgz" tools="$WORK/patcher"
  fetch_asset "theodagan-code-beaver-opencode-${VERSION#v}.tgz" "$tgz"
  mkdir -p "$tools/scripts"
  tar -xzf "$tgz" -C "$WORK" package/scripts/install-patch-config.mjs
  cp "$WORK/package/scripts/install-patch-config.mjs" "$tools/scripts/"
  printf '{ "name": "code-beaver-install-tools", "private": true }\n' > "$tools/package.json"
  install_deps "$tools" jsonc-parser@3.3.1 >/dev/null || die "Could not install jsonc-parser (bun or npm is required)"
  opencode_config_files
  patch_opencode_config "$tools/scripts/install-patch-config.mjs" "$NPM_SPEC" || die "Configuration not updated; nothing removed"
  remove_agent_links
  local old="${CODE_BEAVER_HOME:?}/opencode"
  if [ -d "$old" ]; then
    rm -rf "${old:?}"
    echo "   removed the earlier release copy $old (no longer used)"
  fi
  log "OpenCode plugin registered as $NPM_SPEC"
  echo "   Restart OpenCode to load it. OpenCode fetches new releases itself."
}

install_opencode() {
  if [ "$OPENCODE_SOURCE" = npm ]; then install_opencode_npm; else install_opencode_release; fi
}

# ============================================================================
# Orca plugin
# ============================================================================
# Runs an orca command; when Orca asks for approval (exit 3) it has printed what is granted, so
# ask (or --approve-orca) and rerun it with the fingerprint Orca reported.
orca_approved() { # orca_approved <label> <orca arguments…>
  local label="$1" code=0 fp; shift
  orca "$@" || code=$?
  [ "$code" = 0 ] && return 0
  [ "$code" = 3 ] || return 1
  fp="$(orca "$@" --json 2>/dev/null | node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>{try{process.stdout.write(JSON.parse(s).error.data.approvalFingerprint||"")}catch{}})')" || true
  [ -n "$fp" ] || return 1
  local answer=n
  if [ "$APPROVE_ORCA" = 1 ]; then answer=y; else answer="$(ask "Approve $label as listed above? [y/N]" "n")"; fi
  case "$answer" in
    y|Y|yes) orca "$@" --approve "$fp" ;;
    *) echo "   Not approved. To approve later: orca $* --approve $fp"; return 1 ;;
  esac
}

install_orca_catalog() {
  log "Installing the Orca plugin from the Code Beaver catalog (github.com/$REPO)"
  if ! command -v orca >/dev/null 2>&1; then
    warn "The orca CLI was not found on PATH; install it later:"
    echo "     orca plugin catalog add $REPO"
    echo "     orca plugin install $ORCA_KEY"
    return 0
  fi
  orca_approved "the Code Beaver catalog" plugin catalog add "$REPO" || return 0
  orca_approved "Code Beaver" plugin install "$ORCA_KEY" || return 0
  # The catalog install replaces an earlier folder install of the same plugin.
  if orca plugin list 2>/dev/null | grep -q '^local\.code-beaver '; then
    orca plugin uninstall local.code-beaver >/dev/null && echo "   removed the earlier folder install local.code-beaver"
  fi
  local old="${CODE_BEAVER_HOME:?}/orca"
  if [ -d "$old" ]; then
    rm -rf "${old:?}"
    echo "   removed the earlier copy $old"
  fi
  log "Orca plugin installed as $ORCA_KEY; Orca keeps it current from the catalog"
}

install_orca_folder() {
  log "Installing the Orca plugin (release $VERSION)"
  local dest="${CODE_BEAVER_HOME:?}/orca"
  mkdir -p "$dest"
  local tgz="$WORK/orca.tgz"
  fetch_asset "theodagan-code-beaver-orca-${VERSION#v}.tgz" "$tgz"
  tar -xzf "$tgz" -C "$dest" --strip-components=1
  # Earlier installs kept a private daemon copy here; the plugin now uses the shared one.
  rm -f "${dest:?}/bin/code-beaver"
  rmdir "${dest:?}/bin" 2>/dev/null || true
  log "Plugin installed in $dest"
  if command -v orca >/dev/null 2>&1; then
    orca_approved "Code Beaver" plugin install "$dest" || true
  else
    warn "The orca CLI was not found on PATH; register the plugin later:"
    echo "     orca plugin install $dest"
  fi
}

install_orca() {
  if [ "$ORCA_SOURCE" = folder ]; then install_orca_folder; else install_orca_catalog; fi
}

# ============================================================================
# Claude Code and Codex plugins (experimental): both come from the marketplaces on this
# repository's $EXPERIMENTAL_REF branch
# ============================================================================
# The CLIs get /dev/null as stdin: under `curl | bash` it could be this script itself.
install_claude() {
  log "Installing the experimental Claude Code plugin from github.com/$REPO ($EXPERIMENTAL_REF branch)"
  if ! command -v claude >/dev/null 2>&1; then
    warn "The claude CLI was not found on PATH; install the plugin later:"
    echo "     claude plugin install code-beaver --marketplace $REPO@$EXPERIMENTAL_REF"
    return 0
  fi
  # Adding and installing again change nothing; the two updates bring an earlier install up to date.
  if claude plugin marketplace add "$REPO@$EXPERIMENTAL_REF" </dev/null \
    && claude plugin marketplace update "$MARKETPLACE" </dev/null \
    && claude plugin install "$MARKET_KEY" </dev/null \
    && claude plugin update "$MARKET_KEY" </dev/null; then
    log "Claude Code plugin installed"
    echo "   Start a new Claude Code session, then type /beaver. Rerun this installer to update."
  else
    FAILED="$FAILED Claude-Code"
    warn "Could not install the Claude Code plugin; see the message above. If it says the marketplace"
    warn "was added from another source, remove that one, then rerun this installer:"
    echo "     claude plugin marketplace remove $MARKETPLACE"
  fi
}

install_codex() {
  log "Installing the experimental Codex plugin from github.com/$REPO ($EXPERIMENTAL_REF branch)"
  command -v python3 >/dev/null 2>&1 || warn "The Codex plugin needs python3 (3.9 or later) on PATH"
  if ! command -v codex >/dev/null 2>&1; then
    warn "The codex CLI was not found on PATH; install the plugin later:"
    echo "     codex plugin marketplace add $REPO --ref $EXPERIMENTAL_REF"
    echo "     codex plugin add $MARKET_KEY"
    return 0
  fi
  # `plugin add` installs the marketplace's current version, over an earlier one if there is one.
  if codex plugin marketplace add "$REPO" --ref "$EXPERIMENTAL_REF" </dev/null \
    && codex plugin marketplace upgrade "$MARKETPLACE" </dev/null \
    && codex plugin add "$MARKET_KEY" </dev/null; then
    log "Codex plugin installed"
    echo "   Start a new Codex session and ask it to review your changes. Rerun this installer to update."
  else
    FAILED="$FAILED Codex"
    warn "Could not install the Codex plugin; see the message above. If it says the marketplace"
    warn "was added from another source, remove that one, then rerun this installer:"
    echo "     codex plugin marketplace remove $MARKETPLACE"
  fi
}

# ============================================================================
# Run
# ============================================================================
FAILED=""
install_daemon
[ "$WANT_OPENCODE" = 1 ] && install_opencode
[ "$WANT_ORCA" = 1 ] && install_orca
[ "$WANT_CLAUDE" = 1 ] && install_claude
[ "$WANT_CODEX" = 1 ] && install_codex
restart_daemon

echo
[ -z "$FAILED" ] || die "Not installed:$FAILED (see above). Everything else is in place."
log "Done ($VERSION). Findings, reviews and fixes now outlive the chat. 🦫"
