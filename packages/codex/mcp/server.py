"""Code Beaver for Codex: a stdio MCP server over the `code-beaver` command.

Codex runs shell commands in a sandbox that cannot reach the daemon's Unix socket, while MCP
servers run outside it. This server is a thin client: every operation is one
`code-beaver call <method>`, and the daemon keeps the store and the rules. It runs outside the
sandbox, so it exposes only daemon operations that never write to the checkout.

Standard library only, Python 3.9 or later.
"""

import json
import os
import shutil
import subprocess
import sys
import time
import uuid

VERSION = "0.1.9"
INSTALL = "curl -fsSL https://raw.githubusercontent.com/Theodagan/code-beaver/main/install.sh | bash"
# Codex truncates long tool results, so the captured source is read in pieces.
SOURCE_CHUNK = 24000
STATUS_URI = "ui://code-beaver/statusline"
STATUS_TTL = 15.0


class Failure(Exception):
    """An error written for the agent to read and act on."""


def binary():
    override = os.environ.get("CODE_BEAVER_BIN")
    if override:
        if os.path.isfile(override) and os.access(override, os.X_OK):
            return override
        raise Failure("CODE_BEAVER_BIN is set to %s, which is not an executable file." % override)
    installed = os.path.expanduser("~/.code-beaver/bin/code-beaver")
    if os.path.isfile(installed) and os.access(installed, os.X_OK):
        return installed
    found = shutil.which("code-beaver")
    if found:
        return found
    raise Failure(
        "Code Beaver is not installed (no ~/.code-beaver/bin/code-beaver and none on PATH). "
        "Ask the user to install it: `%s`, or to build it with `cargo build --release` and set "
        "CODE_BEAVER_BIN. Do not download it yourself unless they ask." % INSTALL
    )


def call(method, params, timeout=120):
    try:
        done = subprocess.run(
            [binary(), "call", method, json.dumps(params)],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=timeout,
        )
    except subprocess.TimeoutExpired:
        raise Failure("Code Beaver did not answer %s within %ss; the outcome is unknown." % (method, timeout))
    except OSError as error:
        raise Failure("Could not run Code Beaver: %s" % error)
    if done.returncode != 0:
        message = done.stderr.decode("utf-8", "replace").strip()
        if message.startswith("code-beaver: "):
            message = message[len("code-beaver: "):]
        raise Failure(message or "code-beaver exited with %s" % done.returncode)
    return json.loads(done.stdout.decode("utf-8"))


def checkout(args):
    directory = args.get("directory")
    # This process starts in the plugin folder, so a relative path would name the wrong place.
    if not isinstance(directory, str) or not os.path.isabs(directory):
        raise Failure("directory must be the absolute path of the checkout")
    return directory


def need(args, key):
    value = args.get(key)
    if value is None or value == "":
        raise Failure("%s is required" % key)
    return value


def line_text(line):
    return str(int(line)) if isinstance(line, float) and line.is_integer() else str(line)


def scope_of(state):
    return {
        "checkoutId": state["scope"]["checkoutId"],
        "epoch": state["epoch"],
        "branch": state["scope"].get("scopeRef"),
        "directory": state["scope"].get("canonicalDirectory"),
    }


def findings_list(args, meta):
    state = call("state.get", {"directory": checkout(args)})
    found = []
    for f in state["findings"]:
        if f["state"] != "open" and not args.get("includeClosed"):
            continue
        item = {k: f[k] for k in ("id", "version", "state", "severity", "type", "title", "file")}
        item["line"] = line_text(f["line"])
        if f.get("assessment"):
            item["assessment"] = f["assessment"]["outcome"]
        if f.get("hasDirective"):
            item["hasUserSteering"] = True
        found.append(item)
    pending = [
        {k: r.get(k) for k in ("id", "status", "scope", "message")}
        for r in state["requests"]
        if r.get("status") in ("queued", "uncertain", "running")
    ]
    return dict(scope_of(state), findings=found, pendingReviews=pending)


def finding_get(args, meta):
    directory = checkout(args)
    finding = call("finding.get", {"directory": directory, "findingId": need(args, "findingId")})
    finding.pop("excerpt", None)
    finding["line"] = line_text(finding.get("line"))
    return dict(scope_of(call("state.get", {"directory": directory})), finding=finding)


def review_start(args, meta):
    directory = checkout(args)
    # The daemon keeps one active request per session: the Codex thread is the session.
    session = "codex-%s" % (meta.get("threadId") or os.getpid())
    params = {"directory": directory, "sessionId": session, "actionId": "codex-%s" % uuid.uuid4().hex}
    params["scope"] = need(args, "scope")
    for key in ("base", "range", "paths", "instructions", "name"):
        if args.get(key):
            params[key] = args[key]
    asked_at = int(time.time() * 1000)
    started = call("review.start", params)
    request = started["request"]
    existing = request["createdAt"] < asked_at
    if request["status"] == "uncertain" and not existing:
        request = call("review.launched", {"directory": directory, "requestId": request["id"], "agent": "Codex"})
    snapshot = request.get("snapshot") or {}
    result = {
        "requestId": request["id"],
        "fingerprint": snapshot.get("sourceFingerprint"),
        "status": request["status"],
        "scope": request["scope"],
        "baseRef": snapshot.get("baseRef"),
        "changedFiles": snapshot.get("changedFiles"),
        "skippedFiles": snapshot.get("skippedFiles"),
    }
    if existing:
        result["existing"] = (
            "This conversation already had a pending review request, returned here; nothing new was "
            "captured. Finish it, or cancel it with review_cancel (user's approval) before starting another."
        )
    return result


BRIEF_PREFACE = """You are running inside Codex, whose sandbox cannot reach Code Beaver from the shell.
Do not run the `code-beaver` commands below and do not write a report file. Use this server's tools:
- "review source" -> review_source (follow nextOffset until it is null);
- "review publish" -> review_publish, passing the report object as `report`.

---

"""


def review_brief(args, meta):
    brief = call("review.brief", {"directory": checkout(args), "requestId": need(args, "requestId")})
    return BRIEF_PREFACE + brief["brief"]


def review_source(args, meta):
    source = call("review.source", {"directory": checkout(args), "requestId": need(args, "requestId")})
    patch = source.get("capturedPatch") or ""
    offset = max(int(args.get("offset") or 0), 0)
    end = offset + SOURCE_CHUNK
    if end < len(patch):
        # Cut at a line boundary.
        newline = patch.rfind("\n", offset, end)
        if newline > offset:
            end = newline + 1
    else:
        end = len(patch)
    header = {
        "fingerprint": source.get("sourceFingerprint"),
        "scope": (source.get("scope") or {}).get("mode"),
        "baseRef": source.get("baseRef"),
        "focus": source.get("focus"),
        "changedFiles": source.get("changedFiles"),
        "patchCharacters": len(patch),
        "offset": offset,
        "nextOffset": end if end < len(patch) else None,
    }
    return json.dumps(header, ensure_ascii=False) + "\n\n" + patch[offset:end]


def review_publish(args, meta):
    report = need(args, "report")
    if not isinstance(report, dict):
        raise Failure("report must be a JSON object")
    report = dict(report)
    patches = args.get("patches") or report.pop("patches", None)
    result = call(
        "review.publish",
        {
            "directory": checkout(args),
            "requestId": need(args, "requestId"),
            "fingerprint": need(args, "fingerprint"),
            "report": report,
            "patches": patches,
        },
    )
    return {k: result[k] for k in ("reviewId", "name", "ids")}


def review_cancel(args, meta):
    return call(
        "review.cancel",
        {"directory": checkout(args), "requestId": need(args, "requestId"), "confirmed": args.get("confirmed") is True},
    )


def actor():
    return os.environ.get("CODE_BEAVER_ACTOR") or "codex"


def resolve(args, meta):
    items = need(args, "findings")
    result = call(
        "finding.resolve",
        {
            "directory": checkout(args),
            "expectedCheckoutId": need(args, "expectedCheckoutId"),
            "expectedEpoch": need(args, "expectedEpoch"),
            "actionId": "codex-%s" % uuid.uuid4().hex,
            "findings": items,
            "actor": actor(),
            "note": args.get("note"),
        },
    )
    results = result.get("results") or []
    if not all(r.get("resolved") for r in results):
        raise Failure("Some findings were NOT resolved: " + json.dumps(results))
    return result


def assess(args, meta):
    finding = call(
        "finding.assess",
        {
            "directory": checkout(args),
            "findingId": need(args, "findingId"),
            "outcome": need(args, "outcome"),
            "note": args.get("note"),
            "actor": actor(),
        },
    )
    return {k: finding.get(k) for k in ("id", "state", "version", "assessment")}


def tool(name, description, properties, required, read_only=False, destructive=False):
    properties = dict({"directory": {"type": "string", "description": "Absolute path of the checkout"}}, **properties)
    return {
        "name": name,
        "description": description,
        "inputSchema": {
            "type": "object",
            "properties": properties,
            "required": ["directory"] + required,
            "additionalProperties": False,
        },
        "annotations": {"readOnlyHint": read_only, "destructiveHint": destructive, "openWorldHint": False},
    }


STRING = {"type": "string"}
INTEGER = {"type": "integer"}

TOOLS = {
    "findings_list": (
        findings_list,
        tool(
            "findings_list",
            "List the retained Code Beaver findings of a checkout and branch, with the checkoutId, epoch "
            "and finding versions that resolve needs, and the pending review requests.",
            {"includeClosed": {"type": "boolean", "description": "Also list resolved, ignored and deferred"}},
            [],
            read_only=True,
        ),
    ),
    "finding_get": (
        finding_get,
        tool(
            "finding_get",
            "One finding in full: evidence, proposed fix, the user's steering, history.",
            {"findingId": STRING},
            ["findingId"],
            read_only=True,
        ),
    ),
    "review_start": (
        review_start,
        tool(
            "review_start",
            "Capture the code to review and reserve a review request. Returns requestId and fingerprint.",
            {
                "scope": {
                    "type": "string",
                    "enum": ["uncommitted", "committed-vs-base", "all-vs-base", "range", "snapshot"],
                    "description": "uncommitted; committed-vs-base (branch commits); all-vs-base (branch "
                    "commits and uncommitted); range (commit range); snapshot (current code, no diff)",
                },
                "base": {"type": "string", "description": "Base branch for the vs-base scopes"},
                "range": {"type": "string", "description": "Commit or A..B, for scope range"},
                "paths": {"type": "array", "items": STRING},
                "instructions": {"type": "string", "description": "The user's focus for this review"},
                "name": STRING,
            },
            ["scope"],
        ),
    ),
    "review_brief": (
        review_brief,
        tool(
            "review_brief",
            "The reviewer's full instructions for a request: method and report format. Read it first.",
            {"requestId": STRING},
            ["requestId"],
            read_only=True,
        ),
    ),
    "review_source": (
        review_source,
        tool(
            "review_source",
            "The immutable captured patch a review is bound to, in pieces: call again with offset = "
            "nextOffset until nextOffset is null.",
            {"requestId": STRING, "offset": INTEGER},
            ["requestId"],
            read_only=True,
        ),
    ),
    "review_publish": (
        review_publish,
        tool(
            "review_publish",
            "Publish a review report against its request and exact fingerprint. The report format is in "
            "review_brief; unknown fields are refused.",
            {
                "requestId": STRING,
                "fingerprint": STRING,
                "report": {"type": "object"},
                "patches": {
                    "type": "object",
                    "description": "Optional exact unified diffs, keyed by zero-based finding index",
                    "additionalProperties": STRING,
                },
            },
            ["requestId", "fingerprint", "report"],
        ),
    ),
    "review_cancel": (
        review_cancel,
        tool(
            "review_cancel",
            "Cancel a pending review request, only when the user asked for it.",
            {"requestId": STRING, "confirmed": {"type": "boolean"}},
            ["requestId", "confirmed"],
            destructive=True,
        ),
    ),
    "resolve": (
        resolve,
        tool(
            "resolve",
            "Report findings whose fix you integrated in this checkout. Take expectedCheckoutId, "
            "expectedEpoch and each expectedVersion from a findings_list made after integrating. A "
            "finished worker or a green build is never a resolution.",
            {
                "expectedCheckoutId": STRING,
                "expectedEpoch": INTEGER,
                "findings": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {"findingId": STRING, "expectedVersion": INTEGER},
                        "required": ["findingId", "expectedVersion"],
                        "additionalProperties": False,
                    },
                    "minItems": 1,
                },
                "note": {"type": "string", "description": "What fixed it"},
            },
            ["expectedCheckoutId", "expectedEpoch", "findings"],
        ),
    ),
    "assess": (
        assess,
        tool(
            "assess",
            "Record whether a finding's problem is still in the code. Does not change its state.",
            {
                "findingId": STRING,
                "outcome": {"type": "string", "enum": ["present", "absent", "unknown"]},
                "note": {"type": "string", "description": "The evidence you checked"},
            },
            ["findingId", "outcome"],
        ),
    ),
}

STATUS_TOOL = {
    "name": "statusline",
    "title": "Code Beaver findings",
    "description": "Show the number of open Code Beaver findings in the Codex footer.",
    "inputSchema": {"type": "object", "properties": {}},
    "annotations": {"readOnlyHint": True, "destructiveHint": False, "openWorldHint": False},
    "_meta": {"openai/ui": {"entrypoints": [{"type": "statusline", "resourceUri": STATUS_URI}]}},
}

_status_cache = {}


def open_findings(directory):
    """(open, high) for a directory, or None outside a checkout. Cached: Codex reads every second."""
    cached = _status_cache.get(directory)
    if cached and time.monotonic() - cached[0] < STATUS_TTL:
        return cached[1]
    try:
        found = [f for f in call("state.get", {"directory": directory}, timeout=3)["findings"] if f["state"] == "open"]
        counts = (len(found), sum(1 for f in found if f["severity"] == "High"))
    except (Failure, ValueError, KeyError):
        counts = None
    _status_cache[directory] = (time.monotonic(), counts)
    return counts


def statusline(state):
    """The footer replaces Codex's own, so it keeps the model, folder and context use."""
    thread = state.get("thread") or {}
    cwd = (thread.get("workspace") or {}).get("cwd") or ""
    model = (thread.get("model") or {}).get("display_name") or "Codex"
    used = ((thread.get("usage") or {}).get("context") or {}).get("used_percentage")
    parts = [model]
    if cwd:
        parts.append(os.path.basename(cwd.rstrip("/")) or cwd)
    if used is not None:
        parts.append("context %d%%" % round(used))
    counts = open_findings(cwd) if os.path.isabs(cwd) else None
    if counts is None:
        parts.append("Code Beaver unavailable")
    elif counts[0] == 0:
        parts.append("no open findings")
    else:
        high = " (%d high)" % counts[1] if counts[1] else ""
        parts.append("%d open finding%s%s" % (counts[0], "" if counts[0] == 1 else "s", high))
    return {"type": "row", "props": {"gap": 2}, "children": [{"type": "text", "children": [p]} for p in parts]}


class Unknown(Exception):
    pass


def respond(method, params):
    if method == "initialize":
        return {
            "protocolVersion": params.get("protocolVersion") or "2025-06-18",
            "capabilities": {"tools": {}, "resources": {}},
            "serverInfo": {"name": "code-beaver", "version": VERSION},
        }
    if method == "ping":
        return {}
    if method == "tools/list":
        return {"tools": [spec for _, spec in TOOLS.values()] + [STATUS_TOOL]}
    if method == "tools/call":
        name = params.get("name")
        if name == "statusline":
            return {"content": [{"type": "text", "text": "Select it with /statusline."}]}
        if name not in TOOLS:
            raise ValueError("Unknown tool: %s" % name)
        try:
            result = TOOLS[name][0](params.get("arguments") or {}, params.get("_meta") or {})
        except Failure as error:
            return {"content": [{"type": "text", "text": str(error)}], "isError": True}
        text = result if isinstance(result, str) else json.dumps(result, ensure_ascii=False)
        return {"content": [{"type": "text", "text": text}]}
    if method == "resources/list":
        return {"resources": [{"name": "statusline", "uri": STATUS_URI, "mimeType": "application/json"}]}
    if method == "resources/templates/list":
        return {"resourceTemplates": []}
    if method == "resources/read":
        if params.get("uri") != STATUS_URI:
            raise ValueError("Unknown resource")
        state = (params.get("_meta") or {}).get("com.openai/codex-statusline-state") or {}
        return {
            "contents": [
                {"uri": STATUS_URI, "mimeType": "application/json", "text": json.dumps(statusline(state))}
            ]
        }
    raise Unknown(method)


def main():
    for line in sys.stdin.buffer:
        reply = {"jsonrpc": "2.0", "id": None}
        try:
            request = json.loads(line)
            if "id" not in request:
                continue
            reply["id"] = request["id"]
            reply["result"] = respond(request.get("method"), request.get("params") or {})
        except Unknown:
            reply["error"] = {"code": -32601, "message": "Method not found"}
        except Exception as error:  # one bad request must not end the server
            reply["error"] = {"code": -32602, "message": str(error)}
        print(json.dumps(reply), flush=True)


if __name__ == "__main__":
    main()
