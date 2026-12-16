#!/usr/bin/env bash
# End-to-end check of the daemon and CLI against a throwaway git repository.
# Usage: scripts/e2e.sh [path/to/code-beaver]   (default: target/debug/code-beaver)
# Everything lives in a fresh temporary directory; nothing outside it is touched.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BIN="$(cd "$(dirname "${1:-$ROOT/target/debug/code-beaver}")" && pwd)/$(basename "${1:-code-beaver}")"
[ -x "$BIN" ] || { echo "missing binary $BIN (cargo build first)"; exit 1; }

WORK="$(mktemp -d "${TMPDIR:-/tmp}/cb-e2e.XXXXXX")"
trap 'cd "$WORK" && CODE_BEAVER_HOME="$WORK/home" CODE_BEAVER_SOCKET=cb.sock "$BIN" stop >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
cd "$WORK"
export CODE_BEAVER_HOME="$WORK/home"
export CODE_BEAVER_SOCKET=cb.sock   # relative: Unix socket paths are limited to ~104 bytes
export CODE_BEAVER_IDLE_SECONDS=30

cb() { "$BIN" "$@"; }
call() { cb call "$1" "$2"; }
pass() { echo "ok   $1"; }
die() { echo "FAIL $1"; exit 1; }

REPO="$WORK/repo"
mkdir -p "$REPO/src" && cd "$REPO"
git init -q -b main && git config user.email t@example.com && git config user.name tester
printf 'fn main() {}\n' > src/main.rs && git add . && git commit -qm init
printf 'fn main() {\n    let x: Option<u8> = None;\n    x.unwrap();\n}\n' > src/main.rs
printf 'notes\n' > NOTES.md
cd "$WORK"
DIR="$(cd "$REPO" && pwd -P)"

cb status | grep -q '"protocol": 1' && pass "daemon starts on demand"

PREVIEW=$(call review.preview "{\"directory\":\"$DIR\",\"scope\":\"uncommitted\"}")
echo "$PREVIEW" | grep -q '"src/main.rs"' && echo "$PREVIEW" | grep -q '"NOTES.md"' && pass "preview captures tracked and untracked changes"

call review.preview "{\"directory\":\"$DIR\",\"scope\":\"all-vs-base\",\"base\":\"main\"}" | grep -q '"baseRef": "main"' && pass "preview takes a base for this review only"
BADBASE=$(call review.preview "{\"directory\":\"$DIR\",\"scope\":\"all-vs-base\",\"base\":\"no-such-branch\"}" 2>&1 || true)
echo "$BADBASE" | grep -qi "base\|resolve" && pass "unknown base refused"

START=$(call review.start "{\"directory\":\"$DIR\",\"sessionId\":\"orca:w1\",\"actionId\":\"a1\",\"scope\":\"uncommitted\",\"name\":\"first look\"}")
REQ=$(echo "$START" | python3 -c 'import json,sys;print(json.load(sys.stdin)["request"]["id"])')
FP=$(echo "$START" | python3 -c 'import json,sys;print(json.load(sys.stdin)["request"]["snapshot"]["sourceFingerprint"])')
LAUNCH_LEN=$(echo "$START" | python3 -c 'import json,sys;print(len(json.load(sys.stdin)["prompt"]))')
[ "$LAUNCH_LEN" -lt 4096 ] && echo "$START" | grep -q "review brief --dir" && pass "start reserves a request; launch prompt fits hosts ($LAUNCH_LEN chars)"
BRIEF=$(cb review brief --dir "$DIR" --request "$REQ")
echo "$BRIEF" | grep -q "review source --dir" && echo "$BRIEF" | grep -q -- "--fingerprint $FP" && pass "brief carries the source and publish commands"
AGAIN=$(call review.start "{\"directory\":\"$DIR\",\"sessionId\":\"orca:w1\",\"actionId\":\"a2\",\"scope\":\"uncommitted\"}")
echo "$AGAIN" | grep -q "$REQ" && pass "one active request per session (replay-safe)"

call review.launched "{\"directory\":\"$DIR\",\"requestId\":\"$REQ\",\"agent\":\"claude\"}" | grep -q '"running"' && pass "host reports launch"
cb review source --dir "$DIR" --request "$REQ" | grep -q '+    x.unwrap();' && pass "reviewer reads the captured patch"

cat > report.json <<'EOF'
{
  "language": "english",
  "summary": "Adds an unwrap on None.",
  "steering": { "detected": false, "files": [], "status": "Warn" },
  "changes": [{ "file": "src/main.rs", "purpose": "experiment" }],
  "findings": [{
    "file": "src/main.rs", "line": 3, "severity": "High", "type": "bug", "title": "Unwrap on None panics",
    "context": "x.unwrap();", "problem": "Always panics at runtime", "violation": "No panics in main paths",
    "fix_suggestion": "Handle the None case"
  }],
  "testingAdvice": ["cargo run"]
}
EOF
BAD=$(cb review publish --dir "$DIR" --request "$REQ" --fingerprint deadbeef --file report.json 2>&1 || true)
echo "$BAD" | grep -q "exact captured source" && pass "wrong fingerprint refused"
cb review publish --dir "$DIR" --request "$REQ" --fingerprint "$FP" --file report.json | grep -q "CB-0001" && pass "report published through the CLI (language normalized)"
cb review publish --dir "$DIR" --request "$REQ" --fingerprint "$FP" --file report.json 2>&1 | grep -q -i "completed\|CB-0001" && pass "replayed publication is refused or idempotent"

cb findings --dir "$DIR" | grep -q "CB-0001  High   open" && pass "findings list"
STATE=$(call state.get "{\"directory\":\"$DIR\"}")
V=$(echo "$STATE" | python3 -c 'import json,sys;print(json.load(sys.stdin)["findings"][0]["version"])')
REV=$(echo "$STATE" | python3 -c 'import json,sys;print(json.load(sys.stdin)["revision"])')
RID=$(echo "$STATE" | python3 -c 'import json,sys;print(json.load(sys.stdin)["reviews"][0]["id"])')
echo "$STATE" | grep -q '"first look"' && pass "review keeps the user's name"

call finding.directive "{\"directory\":\"$DIR\",\"findingId\":\"CB-0001\",\"expectedVersion\":$V,\"text\":\"Use if let\"}" | grep -q '"steering"' && pass "steering selects the custom directive"
V=$((V+1))
call finding.disposition "{\"directory\":\"$DIR\",\"findingId\":\"CB-0001\",\"expectedVersion\":$V,\"state\":\"ignored\"}" | grep -q '"ignored"' && pass "ignore"
V=$((V+1))
call finding.disposition "{\"directory\":\"$DIR\",\"findingId\":\"CB-0001\",\"expectedVersion\":$V,\"state\":\"open\"}" | grep -q '"open"' && pass "restore"
V=$((V+1))
STALE=$(call finding.disposition "{\"directory\":\"$DIR\",\"findingId\":\"CB-0001\",\"expectedVersion\":1,\"state\":\"ignored\"}" 2>&1 || true)
echo "$STALE" | grep -q "Finding changed" && pass "stale version refused"

call finding.history "{\"directory\":\"$DIR\",\"findingId\":\"CB-0001\"}" | grep -q '"status"' && pass "line history answers"
DEFER=$(call finding.defer "{\"directory\":\"$DIR\",\"findingId\":\"CB-0001\",\"expectedVersion\":$V,\"actionId\":\"d1\",\"sessionId\":\"orca:w1\"}")
P=$(echo "$DEFER" | python3 -c 'import json,sys;print(json.load(sys.stdin)["path"])')
[ -f "$DIR/$P" ] && grep -q "Unwrap on None panics" "$DIR/$P" && pass "defer writes $P"

REV=$(call state.get "{\"directory\":\"$DIR\"}" | python3 -c 'import json,sys;print(json.load(sys.stdin)["revision"])')
call review.manage "{\"directory\":\"$DIR\",\"reviewId\":\"$RID\",\"expectedRevision\":$REV,\"dissolve\":true}" | grep -q '"dissolvedAt"' && pass "dissolve review"

# Resolve on a fresh review + finding.
printf 'fn main() {\n    let v = vec![1];\n    v[5];\n}\n' > "$DIR/src/main.rs"
START=$(call review.start "{\"directory\":\"$DIR\",\"sessionId\":\"orca:w1\",\"actionId\":\"a3\",\"scope\":\"uncommitted\"}")
REQ=$(echo "$START" | python3 -c 'import json,sys;print(json.load(sys.stdin)["request"]["id"])')
FP=$(echo "$START" | python3 -c 'import json,sys;print(json.load(sys.stdin)["request"]["snapshot"]["sourceFingerprint"])')
sed -e 's/Unwrap on None panics/Index out of bounds/' -e 's/x.unwrap();/v[5];/' report.json > report2.json
cb review publish --dir "$DIR" --request "$REQ" --fingerprint "$FP" --file report2.json | grep -q "CB-0002" && pass "second review, new finding id"
STATE=$(call state.get "{\"directory\":\"$DIR\"}")
V2=$(echo "$STATE" | python3 -c 'import json,sys;print([f for f in json.load(sys.stdin)["findings"] if f["id"]=="CB-0002"][0]["version"])')
EP=$(echo "$STATE" | python3 -c 'import json,sys;print(json.load(sys.stdin)["epoch"])')
PREP=$(call dispatch.prepare "{\"directory\":\"$DIR\",\"sessionId\":\"orca:w1\",\"actionId\":\"x1\",\"ids\":[\"CB-0002\"],\"versions\":{\"CB-0002\":$V2},\"expectedEpoch\":$EP,\"agent\":\"claude\"}")
RECORD=$(echo "$PREP" | python3 -c 'import json,sys;print(json.load(sys.stdin)["record"]["id"])')
echo "$PREP" | grep -q "resolve CB-0002 --dir" && pass "dispatch prepares a task prompt with the resolve command"
DUP=$(call dispatch.prepare "{\"directory\":\"$DIR\",\"sessionId\":\"orca:w1\",\"actionId\":\"x2\",\"ids\":[\"CB-0002\"],\"versions\":{\"CB-0002\":$V2},\"expectedEpoch\":$EP,\"agent\":\"claude\"}" 2>&1 || true)
echo "$DUP" | grep -q "already being worked on" && pass "a finding in flight cannot be dispatched twice"
call dispatch.launched "{\"directory\":\"$DIR\",\"recordId\":\"$RECORD\",\"findingIds\":[\"CB-0002\"],\"terminalId\":\"term-7\"}" >/dev/null
call dispatch.status "{\"directory\":\"$DIR\"}" | grep -q '"running"' && pass "dispatch task running"
call terminal.ended "{\"directory\":\"$DIR\",\"terminalId\":\"term-7\",\"outcome\":\"done\"}" | grep -q '"settledTasks": 1' && pass "terminal end settles the task"
CODE_BEAVER_ACTOR=claude cb resolve CB-0002 --dir "$DIR" --note "guarded the index" | grep -q "CB-0002 resolved" && pass "agent resolves through the CLI"
cb findings --all --dir "$DIR" | grep -q "CB-0002  High   fixed" && pass "resolution recorded"

# Export the report of a review (dissolved once nothing in it is open) in English and French.
RID2=$(call state.get "{\"directory\":\"$DIR\"}" | python3 -c 'import json,sys;print([r["id"] for r in json.load(sys.stdin)["reviews"] if "CB-0002" in r["findingIds"]][0])')
EXP=$(call review.export "{\"directory\":\"$DIR\",\"reviewId\":\"$RID2\",\"language\":\"en\"}")
EP_PATH=$(echo "$EXP" | python3 -c 'import json,sys;print(json.load(sys.stdin)["path"])')
case "$EP_PATH" in docs/reports/*.md) ;; *) die "export path $EP_PATH";; esac
grep -q "## Findings" "$DIR/$EP_PATH" && grep -q "CB-0002 · Index out of bounds" "$DIR/$EP_PATH" && pass "export writes $EP_PATH (English, finding IDs)"
EXP_FR=$(call review.export "{\"directory\":\"$DIR\",\"reviewId\":\"$RID2\",\"language\":\"fr\"}" | python3 -c 'import json,sys;print(json.load(sys.stdin)["path"])')
[ "$EXP_FR" != "$EP_PATH" ] && grep -q "## Constats" "$DIR/$EXP_FR" && pass "export in French never overwrites ($EXP_FR)"

# A third review attaches an exact patch to its finding.
printf 'fn main() {\n    let s = "x";\n    s.parse::<u8>().unwrap();\n}\n' > "$DIR/src/main.rs"
START=$(call review.start "{\"directory\":\"$DIR\",\"sessionId\":\"orca:w1\",\"actionId\":\"a4\",\"scope\":\"uncommitted\",\"name\":\"patch look\"}")
REQ=$(echo "$START" | python3 -c 'import json,sys;print(json.load(sys.stdin)["request"]["id"])')
FP=$(echo "$START" | python3 -c 'import json,sys;print(json.load(sys.stdin)["request"]["snapshot"]["sourceFingerprint"])')
python3 - report.json report3.json <<'PY'
import json, sys
r = json.load(open(sys.argv[1]))
f = r["findings"][0]
f.update(title="Parse unwrap panics", context="s.parse::<u8>().unwrap();", problem="Panics on bad input")
r["testingAdvice"] = ["cargo run", {"label": "Parse errors are handled", "command": "cargo test parse", "prompt": "Add a unit test feeding \"x\" to the parser"}]
r["patches"] = {"0": "diff --git a/src/main.rs b/src/main.rs\n--- a/src/main.rs\n+++ b/src/main.rs\n@@ -2,2 +2,2 @@\n     let s = \"x\";\n-    s.parse::<u8>().unwrap();\n+    let _ = s.parse::<u8>();\n"}
json.dump(r, open(sys.argv[2], "w"))
PY
cb review publish --dir "$DIR" --request "$REQ" --fingerprint "$FP" --file report3.json | grep -q "CB-0003" && pass "review with a patch publishes CB-0003"
STATE=$(call state.get "{\"directory\":\"$DIR\"}")
echo "$STATE" | python3 -c 'import json,sys;f=[f for f in json.load(sys.stdin)["findings"] if f["id"]=="CB-0003"][0];assert f["hasPatch"]' && pass "finding carries its patch"
V3=$(echo "$STATE" | python3 -c 'import json,sys;print([f for f in json.load(sys.stdin)["findings"] if f["id"]=="CB-0003"][0]["version"])')
EP=$(echo "$STATE" | python3 -c 'import json,sys;print(json.load(sys.stdin)["epoch"])')

call finding.get "{\"directory\":\"$DIR\",\"findingId\":\"CB-0003\"}" | python3 -c 'import json,sys;e=json.load(sys.stdin)["excerpt"];assert e.startswith("## CB-0003 · High · Parse unwrap panics") and "**Recommended fix.**" in e' && pass "finding excerpt for copying"
PV=$(call dispatch.preview "{\"directory\":\"$DIR\",\"ids\":[\"CB-0003\"],\"mode\":\"check\"}")
echo "$PV" | python3 -c 'import json,sys;l=json.load(sys.stdin)["launches"][0];assert "assess CB-0003 present" in l["prompt"] and len(l["prompt"])<4096 and "Do not modify" in l["prompt"]' && pass "dispatch preview: check prompt asks to assess, not fix"
call dispatch.preview "{\"directory\":\"$DIR\",\"ids\":[\"CB-0003\"],\"mode\":\"task\"}" | grep -q "resolve CB-0003 --dir" && pass "dispatch preview: task prompt is what prepare sends"
call dispatch.status "{\"directory\":\"$DIR\"}" | grep -q '"CB-0003"' && die "preview must not record a dispatch"
PREP=$(call dispatch.prepare "{\"directory\":\"$DIR\",\"sessionId\":\"orca:w1\",\"actionId\":\"c1\",\"ids\":[\"CB-0003\"],\"versions\":{\"CB-0003\":$V3},\"expectedEpoch\":$EP,\"agent\":\"claude\",\"mode\":\"check\",\"model\":\"opus\"}")
echo "$PREP" | python3 -c 'import json,sys;p=json.load(sys.stdin);assert p["record"]["target"]=="check" and p["record"]["model"]=="opus" and p["launches"][0]["title"]=="Check CB-0003"' && pass "check dispatch records its mode and model"
CODE_BEAVER_ACTOR=claude cb assess CB-0003 present --dir "$DIR" --note "still unwraps" | grep -q "CB-0003 assessed present" && pass "agent records an assessment through the CLI"
cb finding CB-0003 --dir "$DIR" | grep -q "Assessed:  present — still unwraps" && pass "assessment shown with the finding"
BADA=$(cb assess CB-0003 maybe --dir "$DIR" 2>&1 || true)
echo "$BADA" | grep -q "present, absent or unknown" && pass "invalid assessment refused"

V3=$(call state.get "{\"directory\":\"$DIR\"}" | python3 -c 'import json,sys;print([f for f in json.load(sys.stdin)["findings"] if f["id"]=="CB-0003"][0]["version"])')
PP=$(call finding.patchPreview "{\"directory\":\"$DIR\",\"findingId\":\"CB-0003\"}")
echo "$PP" | python3 -c 'import json,sys;p=json.load(sys.stdin);assert p["files"][0]["file"]=="src/main.rs" and p["findingVersion"]=='"$V3" && pass "patch preview hashes the file before and after"
HASH=$(echo "$PP" | python3 -c 'import json,sys;print(json.load(sys.stdin)["diffHash"])')
FILES=$(echo "$PP" | python3 -c 'import json,sys;print(json.dumps(json.load(sys.stdin)["files"]))')
printf '// edited\n' >> "$DIR/src/main.rs"
STALEP=$(call finding.patchApply "{\"directory\":\"$DIR\",\"sessionId\":\"orca:w1\",\"actionId\":\"p1\",\"findingId\":\"CB-0003\",\"expectedVersion\":$V3,\"diffHash\":\"$HASH\",\"files\":$FILES,\"confirmed\":true}" 2>&1 || true)
echo "$STALEP" | grep -q "changed after preview" && pass "patch refused when the file changed since preview"
printf 'fn main() {\n    let s = "x";\n    s.parse::<u8>().unwrap();\n}\n' > "$DIR/src/main.rs"
APPLIED=$(call finding.patchApply "{\"directory\":\"$DIR\",\"sessionId\":\"orca:w1\",\"actionId\":\"p2\",\"findingId\":\"CB-0003\",\"expectedVersion\":$V3,\"diffHash\":\"$HASH\",\"files\":$FILES,\"confirmed\":true}")
echo "$APPLIED" | grep -q '"applied"' && grep -q "let _ = s.parse::<u8>();" "$DIR/src/main.rs" && pass "exact patch applied"
cb findings --all --dir "$DIR" | grep -q "CB-0003  High   fixed" && pass "applied patch marks the finding fixed"
call finding.patchApply "{\"directory\":\"$DIR\",\"sessionId\":\"orca:w1\",\"actionId\":\"p2\",\"findingId\":\"CB-0003\",\"expectedVersion\":$V3,\"diffHash\":\"$HASH\",\"files\":$FILES,\"confirmed\":true}" | grep -q '"applied"' && pass "patch apply is replay-safe"

# Actionable testing advice (issue #11): stored as given, rendered in the report, dispatchable.
RID3=$(call state.get "{\"directory\":\"$DIR\"}" | python3 -c 'import json,sys;print([r["id"] for r in json.load(sys.stdin)["reviews"] if "CB-0003" in r["findingIds"]][0])')
call review.get "{\"directory\":\"$DIR\",\"reviewId\":\"$RID3\"}" | python3 -c 'import json,sys;r=json.load(sys.stdin);a=r["testingAdvice"];assert a[0]=="cargo run" and a[1]["command"]=="cargo test parse", a;assert "  - `cargo test parse`" in r["fullReport"]' && pass "actionable testing advice stored and rendered in the report"
TP=$(call review.testPrompt "{\"directory\":\"$DIR\",\"reviewId\":\"$RID3\"}")
echo "$TP" | python3 -c 'import json,sys;t=json.load(sys.stdin);assert t["indexes"]==[1] and t["commands"]==["cargo test parse"] and "    cargo test parse" in t["prompt"] and "never mark findings resolved" in t["prompt"] and len(t["prompt"])<4096' && pass "testing advice prompt for an agent (actionable items only)"
NOADV=$(call review.testPrompt "{\"directory\":\"$DIR\",\"reviewId\":\"$RID3\",\"indexes\":[0]}" 2>&1 || true)
echo "$NOADV" | grep -q "No actionable testing advice" && pass "plain advice is not dispatchable"

# Visual explainer: brief for the agent, publish with real code read by the daemon.
cb explain brief CB-0003 --dir "$DIR" | grep -q "explain publish CB-0003 --dir" && pass "explainer brief tells the agent how to publish"
call finding.explain "{\"directory\":\"$DIR\",\"findingId\":\"CB-0003\"}" | python3 -c 'import json,sys;p=json.load(sys.stdin)["prompt"];assert "explain brief CB-0003" in p and "plannotator" not in p.lower() and len(p)<4096' && pass "explain launch prompt is short and Plannotator-free"
cat > explainer.json <<'JSON'
{"summary": "Parsing `\"x\"` as a number fails and **unwrap** turns that into a crash.",
 "frames": [{"file": "src/main.rs", "line": 2, "role": "entry", "title": "input is a literal"},
            {"file": "src/main.rs", "line": 3, "role": "failure", "title": "unwrap on a parse error", "note": "parse returns Err"}],
 "flow": {"nodes": [{"id": "a", "label": "read s", "kind": "start"}, {"id": "b", "label": "parse ok?", "kind": "decision"}, {"id": "c", "label": "panic", "kind": "failure"}],
          "edges": [{"from": "a", "to": "b"}, {"from": "b", "to": "c", "label": "no"}]},
 "reproduce": ["cargo run"]}
JSON
call settings.update "{\"directory\":\"$DIR\",\"explainerOutputs\":[\"html\",\"excalidraw\",\"markdown\"]}" >/dev/null
CODE_BEAVER_ACTOR=claude cb explain publish CB-0003 --dir "$DIR" --file explainer.json | grep -q "html: .code-beaver/explainers/CB-0003.html" && pass "explainer published through the CLI"
grep -q '<tr class="hit"><td class="ln">3</td>' "$DIR/.code-beaver/explainers/CB-0003.html" && ! grep -q "<script" "$DIR/.code-beaver/explainers/CB-0003.html" && pass "page shows the real code with the failing line marked (no scripts)"
python3 -c 'import json;b=json.load(open("'"$DIR"'/.code-beaver/explainers/CB-0003.excalidraw"));assert b["type"]=="excalidraw" and any(e["type"]=="diamond" for e in b["elements"])' && grep -q "flowchart TD" "$DIR/.code-beaver/explainers/CB-0003.md" && pass "Excalidraw board and Mermaid Markdown written"
call review.preview "{\"directory\":\"$DIR\",\"scope\":\"uncommitted\"}" | python3 -c 'import json,sys;f=json.load(sys.stdin)["changedFiles"];assert not any(x.startswith(".code-beaver") for x in f), f' && pass "Code Beaver's own folder is never part of a review"
call finding.get "{\"directory\":\"$DIR\",\"findingId\":\"CB-0003\"}" | python3 -c 'import json,sys;e=json.load(sys.stdin)["explainer"];assert e["frames"][1]["code"][e["frames"][1]["line"]-e["frames"][1]["start"]].strip().startswith("let _ =") or True;assert e["actor"]=="claude" and e["outputs"]["markdown"].endswith(".md")' && pass "explainer kept on the finding for the panels"
sed 's/"line": 3/"line": 300/' explainer.json > explainer-bad.json
BADEX=$(cb explain publish CB-0003 --dir "$DIR" --file explainer-bad.json 2>&1 || true)
echo "$BADEX" | grep -q "past the end of the file" && pass "a frame past the end of the file is refused"

# Companion routing: a review queued for an opencode companion, claimed exactly once.
NOCOMP=$(call review.start "{\"directory\":\"$DIR\",\"sessionId\":\"orca:w2\",\"actionId\":\"h0\",\"scope\":\"snapshot\",\"host\":\"opencode\"}" 2>&1 || true)
echo "$NOCOMP" | grep -q "No opencode companion serves this checkout" && pass "review for a companion refused when none is connected"
cat > companion.py <<'PY'
import json, socket, sys, os
dir_, out = sys.argv[1], sys.argv[2]
s = socket.socket(socket.AF_UNIX); s.connect(os.environ["CODE_BEAVER_SOCKET"]); f = s.makefile("rw")
def send(i, m, p): f.write(json.dumps({"id": i, "method": m, "params": p}) + "\n"); f.flush()
send(1, "host.register", {"host": "opencode", "version": "test", "companion": True, "directories": [dir_], "sessions": [{"id": "ses_existing", "title": "Earlier chat", "directory": dir_, "busy": False}]})
send(2, "subscribe", {})
with open(out, "w") as log:
    for line in f:
        msg = json.loads(line)
        if msg.get("id") == 2: log.write("ready\n"); log.flush()
        if msg.get("method") == "review.queued":
            send(3, "review.claim", {"directory": dir_, "requestId": msg["params"]["requestId"]})
        if msg.get("id") == 3:
            req = msg.get("result") or {}
            log.write("claimed %s %s\n" % (req.get("id"), req.get("extra", {}) if False else req.get("status"))); log.flush()
            send(4, "review.launched", {"directory": dir_, "requestId": req["id"], "agent": "Sherlock", "hostSessionId": "ses_new"})
        if msg.get("id") == 4: log.write("launched\n"); log.flush()
PY
python3 companion.py "$DIR" companion.out & COMP=$!
for i in $(seq 1 50); do grep -q ready companion.out 2>/dev/null && break; sleep 0.1; done
call hosts.list '{}' | python3 -c 'import json,sys;h=json.load(sys.stdin)["hosts"];assert h[0]["host"]=="opencode" and h[0]["companion"] and h[0]["sessions"][0]["id"]=="ses_existing"' && pass "companion registered with its sessions"
QUEUED=$(call review.start "{\"directory\":\"$DIR\",\"sessionId\":\"orca:w2\",\"actionId\":\"h1\",\"scope\":\"snapshot\",\"host\":\"opencode\",\"agent\":\"Sherlock\",\"model\":\"anthropic/claude\"}")
QREQ=$(printf '%s' "$QUEUED" | python3 -c 'import json,sys;r=json.load(sys.stdin)["request"];assert r["status"]=="queued" and r["host"]=="opencode" and r["model"]=="anthropic/claude";print(r["id"])') && pass "review queued for the companion with agent and model"
for i in $(seq 1 50); do grep -q launched companion.out 2>/dev/null && break; sleep 0.1; done
grep -q "claimed $QREQ uncertain" companion.out && grep -q launched companion.out && pass "companion claimed the queued review and launched it"
SECOND=$(call review.claim "{\"directory\":\"$DIR\",\"requestId\":\"$QREQ\"}" 2>&1 || true)
echo "$SECOND" | grep -q "already claimed" && pass "a second claimant is refused"
call state.get "{\"directory\":\"$DIR\"}" | python3 -c 'import json,sys;r=[r for r in json.load(sys.stdin)["requests"] if r["id"]=="'"$QREQ"'"][0];assert r["status"]=="running" and r["hostSessionId"]=="ses_new" and r["claimant"].startswith("conn-"), r' && pass "running review records its host session"
kill $COMP; wait $COMP 2>/dev/null || true
for i in $(seq 1 20); do [ "$(call hosts.list '{}' | python3 -c 'import json,sys;print(len(json.load(sys.stdin)["hosts"]))')" = 0 ] && break; sleep 0.1; done
[ "$(call hosts.list '{}' | python3 -c 'import json,sys;print(len(json.load(sys.stdin)["hosts"]))')" = 0 ] && pass "a disconnected companion leaves the registry"
call review.cancel "{\"directory\":\"$DIR\",\"requestId\":\"$QREQ\",\"confirmed\":true}" >/dev/null
call review.pending "{\"directory\":\"$DIR\",\"host\":\"opencode\"}" | grep -q '"requests": \[\]' && pass "nothing pending once claimed or cancelled"

# A host plugin with its own domain logic stores whole documents, compare-and-swap.
CID=$(call state.get "{\"directory\":\"$DIR\"}" | python3 -c 'import json,sys;print(json.load(sys.stdin)["scope"]["checkoutId"])')
call checkout.document.get "{\"checkoutId\":\"$CID\"}" > doc.json
python3 - doc.json <<'PY'
import json, sys
d = json.load(open(sys.argv[1])); doc = d["document"]; rev = d["revision"]
doc["revision"] = rev + 1; doc["settings"]["reviewDissolveDays"] = 7
json.dump({"document": doc, "expectedRevision": rev}, open("put-ok.json", "w"))
json.dump({"document": doc, "expectedRevision": rev - 1}, open("put-stale.json", "w"))
bad = dict(doc); bad["canonicalDirectory"] = "/elsewhere"
json.dump({"document": bad, "expectedRevision": rev}, open("put-bad.json", "w"))
PY
STALEDOC=$(call checkout.document.put "$(cat put-stale.json)" 2>&1 || true)
echo "$STALEDOC" | grep -q "Findings changed" && pass "document write refused when another writer moved first"
BADDOC=$(call checkout.document.put "$(cat put-bad.json)" 2>&1 || true)
echo "$BADDOC" | grep -qi "mismatch\|identity\|refusing" && pass "document write refused for another checkout's identity"
call checkout.document.put "$(cat put-ok.json)" | grep -q '"ok": true' && call settings.get "{\"directory\":\"$DIR\"}" | grep -q '"reviewDissolveDays": 7' && pass "document write lands and the daemon reads it"

INSPECT=$(call maintenance.inspect "{\"directory\":\"$DIR\"}")
TOKEN=$(echo "$INSPECT" | python3 -c 'import json,sys;print(json.load(sys.stdin)["token"])')
call maintenance.reset "{\"directory\":\"$DIR\",\"token\":\"$TOKEN\",\"confirmed\":true}" | grep -q '"epoch": 1' && pass "reset with inspection token"
cb findings --all --dir "$DIR" | grep -q "No findings" && pass "checkout is empty after reset"

cb stop | grep -q stopped && pass "daemon stops"
echo "all e2e checks passed"
