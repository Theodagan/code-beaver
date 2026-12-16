#!/usr/bin/env bash
# Runs opencode on this machine with this repository's Code Beaver plugin, isolated from your own
# opencode: its own config, agents, sessions and caches under .sandbox/opencode, and a private
# server (--standalone), never your background service. It shares the Code Beaver daemon with
# Orca, so in an Orca terminal it runs as Orca's companion (reviews started from Orca's panel).
#
#   scripts/opencode-sandbox.sh [--host-auth] [--fresh] [PROJECT] [-- opencode args…]
#
#   PROJECT        the checkout to open (default: a demo copy in .sandbox/demo, which comes with a
#                  mocked, already published review: 5 findings, to explore the UI)
#   --host-auth    copy your opencode provider logins into the sandbox (once; re-run to refresh)
#   --fresh        delete the sandbox's config, sessions and logins first
#   -- …           extra opencode arguments, or `-- debug agents` etc.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SANDBOX="$ROOT/.sandbox/opencode"
host_auth=0
project=""
extra=()
while [ $# -gt 0 ]; do
  case "$1" in
    --host-auth) host_auth=1 ;;
    --fresh) rm -rf "$SANDBOX" ;;
    --) shift; extra=("$@"); break ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) project="$1" ;;
  esac
  shift
done

command -v opencode >/dev/null || { echo "opencode is not installed" >&2; exit 1; }
command -v bun >/dev/null || { echo "bun is needed for the plugin's dependencies" >&2; exit 1; }

# The daemon: the one Orca's plugin ships, else a release build of this repository.
daemon="$ROOT/packages/orca/bin/code-beaver"
if [ ! -x "$daemon" ]; then
  (cd "$ROOT" && cargo build --release >/dev/null)
  daemon="$ROOT/target/release/code-beaver"
fi
[ -d "$ROOT/packages/opencode/node_modules" ] || (cd "$ROOT/packages/opencode" && bun install --frozen-lockfile >/dev/null)
[ -d "$ROOT/packages/opencode/plugins/code-beaver/node_modules" ] || (cd "$ROOT/packages/opencode/plugins/code-beaver" && bun install >/dev/null)

mkdir -p "$SANDBOX"/{config,data,state,cache} "$SANDBOX/config/opencode/agents"
chmod 700 "$ROOT/.sandbox" "$SANDBOX"
export XDG_CONFIG_HOME="$SANDBOX/config" XDG_DATA_HOME="$SANDBOX/data" XDG_STATE_HOME="$SANDBOX/state" XDG_CACHE_HOME="$SANDBOX/cache"
cat > "$SANDBOX/config/opencode/opencode.json" <<JSON
{
  "\$schema": "https://opencode.ai/config.json",
  "instructions": ["$ROOT/packages/opencode/instructions/code-beaver-resolution.md"],
  "plugins": [
    {
      "package": "$ROOT/packages/opencode/plugins/code-beaver",
      "options": { "findingRetentionDays": 30, "toolGrantExclude": [], "daemonPath": "$daemon" }
    }
  ]
}
JSON
ln -sf "$ROOT/packages/opencode/agents/Sherlock.md" "$SANDBOX/config/opencode/agents/Sherlock.md"

if [ "$host_auth" = 1 ]; then
  # Export from your real store (normal environment), import into the sandbox's private server.
  logins="$(mktemp)"
  trap 'rm -f "$logins"' EXIT
  (umask 077 && env -u XDG_CONFIG_HOME -u XDG_DATA_HOME -u XDG_STATE_HOME -u XDG_CACHE_HOME opencode auth export > "$logins")
  opencode auth import "$logins" --standalone >/dev/null
  rm -f "$logins"
  echo "Copied your opencode logins into the sandbox."
fi

if [ -z "$project" ]; then
  project="$ROOT/.sandbox/demo"
  if [ ! -d "$project/.git" ]; then
    rm -rf "$project" && mkdir -p "$project"
    cp -R "$ROOT/docker/opencode/demo/." "$project/"
    (cd "$project" && rm -f .code-beaver-demo && mv src/cart.ts.changed /tmp/code-beaver-cart.$$ \
      && git init -q -b main && git add . && git -c user.name=sandbox -c user.email=sandbox@code-beaver.invalid commit -qm "demo: initial version" \
      && mv /tmp/code-beaver-cart.$$ src/cart.ts)
    echo "Demo project: $project (src/cart.ts has uncommitted changes to review)"
  fi
  # A finished, mocked review so the UI can be explored without running a reviewer (idempotent).
  "$ROOT/docker/opencode/seed-review.sh" "$daemon" "$project" "$ROOT/docker/opencode/demo-review/report.json" \
    || echo "Could not seed the demo review (the UI still works; start a review yourself)." >&2
fi
cd "$project"
if [ ${#extra[@]} -gt 0 ]; then exec opencode "${extra[@]}" --standalone; fi
exec opencode --standalone
