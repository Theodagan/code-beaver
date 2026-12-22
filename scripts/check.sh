#!/usr/bin/env bash
# Every check, in the order a failure is cheapest to read:
# Rust unit tests → daemon/CLI end-to-end → opencode plugin (typecheck, suites, against the
# daemon) → opencode install end-to-end → Orca worker loads under Node → Orca manifest, panel
# render and worker test.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# Shipped installer copies must not drift from the canonical root install.sh.
diff -q install.sh packages/opencode/install.sh >/dev/null
diff -q install.sh packages/orca/install.sh >/dev/null
# Both plugins provision the shared daemon with the same module (packages/orca/src is canonical).
diff -q packages/orca/src/daemon-provision.ts packages/opencode/plugins/code-beaver/src/adapters/driven/daemon/daemon-provision.ts >/dev/null
# Every published manifest carries the release version (Orca shows orca-plugin.json's).
node -e '
const v = require("./packages/opencode/package.json").version
const m = require("./packages/orca/orca-plugin.json").version
const o = require("./packages/orca/package.json").version
// The daemon reports the release version too: the plugins provision by comparing against it.
const c = /\[workspace\.package\][^[]*?\nversion = "([^"]+)"/.exec(require("fs").readFileSync("Cargo.toml", "utf8"))?.[1]
if (m !== v || o !== v || c !== v) { console.error(`version drift: opencode ${v}, orca ${o}, orca-plugin.json ${m}, Cargo.toml ${c}`); process.exit(1) }'

echo "== cargo test"
cargo test --quiet
echo "== daemon + CLI end-to-end"
cargo build --quiet
scripts/e2e.sh target/debug/code-beaver
echo "== opencode plugin"
scripts/check-opencode.sh
echo "== opencode install end-to-end (installer, permissions, TUI load)"
out="$(scripts/opencode-install-e2e.py 2>&1)" || { echo "$out"; exit 1; }; echo "$out" | tail -1
echo "== Orca plugin"
scripts/build-orca.sh >/dev/null
cd packages/orca
# The worker keeps the shared daemon current; checks must never touch the real one, nor download
# (an empty asset folder makes provisioning fail fast and leave things as they are).
export CODE_BEAVER_HOME="$(mktemp -d "${TMPDIR:-/tmp}/cb-check-home.XXXXXX")"
export CODE_BEAVER_ASSET_DIR="$CODE_BEAVER_HOME/no-assets"
mkdir -p "$CODE_BEAVER_ASSET_DIR"
# The checks start a daemon in that home: stop it (only it) before removing the home.
orca_daemon="$PWD/bin/code-beaver"
trap '"$orca_daemon" stop >/dev/null 2>&1; rm -rf "${CODE_BEAVER_HOME:?}"' EXIT
# Orca runs the worker with Node's type stripping: no enums, no parameter properties, explicit .ts imports.
node --no-warnings --input-type=module -e "import('./src/worker.ts').then(() => console.log('worker loads under Node'))"
orca plugin validate . | head -1
orca plugin check . | tail -n +2
orca plugin test .
echo "all checks passed"
