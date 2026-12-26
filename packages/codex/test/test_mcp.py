#!/usr/bin/env python3
"""End-to-end test of the Codex MCP server against its own daemon.

    python3 packages/codex/test/test_mcp.py [path/to/code-beaver]

The daemon runs in a throwaway data directory and socket; the real one is never touched.
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile

PLUGIN = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BINARY = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(PLUGIN, "../../target/release/code-beaver"))


class Server:
    def __init__(self, env):
        self.process = subprocess.Popen(
            [sys.executable, "./mcp/server.py"], cwd=PLUGIN, env=env, text=True,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        )
        self.id = 0

    def request(self, method, params=None):
        self.id += 1
        self.process.stdin.write(json.dumps({"jsonrpc": "2.0", "id": self.id, "method": method, "params": params or {}}) + "\n")
        self.process.stdin.flush()
        reply = json.loads(self.process.stdout.readline())
        assert reply["id"] == self.id, reply
        return reply

    def tool(self, name, arguments, thread="thread-1", fails=False):
        reply = self.request("tools/call", {"name": name, "arguments": arguments, "_meta": {"threadId": thread}})
        result = reply["result"]
        text = result["content"][0]["text"]
        assert bool(result.get("isError")) == fails, "%s: %s" % (name, text)
        if fails or name in ("review_brief", "review_source"):
            return text
        return json.loads(text)

    def close(self):
        self.process.stdin.close()
        self.process.wait(timeout=10)


def git(repo, *args):
    subprocess.run(["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid"] + list(args), check=True)


def write(path, text):
    with open(path, "w") as handle:
        handle.write(text)


def report(findings):
    return {
        "language": "en",
        "summary": "Test review.",
        "steering": {"detected": False, "files": [], "status": "Warn"},
        "changes": [{"file": "app.py", "purpose": "Changes the index"}],
        "findings": findings,
        "testingAdvice": ["Call get([1], 0)"],
    }


def finding(title, severity):
    return {
        "file": "app.py", "line": 2, "severity": severity, "type": "bug", "title": title,
        "context": "return a[i + 1]", "problem": "Reads past the end.", "violation": "Correctness",
        "fix_suggestion": "Use a[i].",
    }


def main():
    root = os.path.realpath(tempfile.mkdtemp(prefix="cbx.", dir="/tmp"))
    env = dict(
        os.environ,
        CODE_BEAVER_BIN=BINARY,
        CODE_BEAVER_HOME=os.path.join(root, "home"),
        CODE_BEAVER_SOCKET=os.path.join(root, "d.sock"),
    )
    env.pop("CODE_BEAVER_ACTOR", None)
    repo = os.path.join(root, "repo")
    os.mkdir(repo)
    git(repo, "init", "-qb", "main")
    write(os.path.join(repo, "app.py"), "def get(a, i):\n    return a[i]\n")
    git(repo, "add", ".")
    git(repo, "commit", "-qm", "init")
    write(os.path.join(repo, "app.py"), "def get(a, i):\n    return a[i + 1]\n" + "# filler line\n" * 4000)

    server = Server(env)
    try:
        hello = server.request("initialize", {"protocolVersion": "2025-06-18"})["result"]
        assert hello["serverInfo"]["name"] == "code-beaver"
        names = [t["name"] for t in server.request("tools/list")["result"]["tools"]]
        assert names == ["findings_list", "finding_get", "review_start", "review_brief", "review_source",
                         "review_publish", "review_cancel", "resolve", "assess", "statusline"], names

        # Starts the daemon on demand.
        empty = server.tool("findings_list", {"directory": repo})
        assert empty["findings"] == [] and empty["branch"] == "refs/heads/main", empty
        assert "absolute" in server.tool("findings_list", {"directory": "."}, fails=True)

        started = server.tool("review_start", {"directory": repo, "scope": "uncommitted"})
        request, fingerprint = started["requestId"], started["fingerprint"]
        assert started["status"] == "running" and started["changedFiles"] == ["app.py"], started
        again = server.tool("review_start", {"directory": repo, "scope": "snapshot"})
        assert again["requestId"] == request and "existing" in again, again

        brief = server.tool("review_brief", {"directory": repo, "requestId": request})
        assert "review_publish" in brief and fingerprint in brief

        patch, offset, pieces = "", 0, 0
        while offset is not None:
            text = server.tool("review_source", {"directory": repo, "requestId": request, "offset": offset})
            header, piece = text.split("\n\n", 1)
            header = json.loads(header)
            patch, offset, pieces = patch + piece, header["nextOffset"], pieces + 1
        assert pieces > 1 and len(patch) == header["patchCharacters"] and patch.count("+# filler line") == 4000, pieces

        publish = {"directory": repo, "requestId": request, "fingerprint": fingerprint,
                   "report": report([finding("Off by one", "High"), finding("No bounds check", "Low")])}
        wrong = server.tool("review_publish", dict(publish, fingerprint="0" * 64), fails=True)
        assert "exact captured source" in wrong, wrong
        published = server.tool("review_publish", publish)
        assert published["ids"] == ["CB-0001", "CB-0002"], published

        listed = server.tool("findings_list", {"directory": repo})
        versions = {f["id"]: f["version"] for f in listed["findings"]}
        assert sorted(versions) == ["CB-0001", "CB-0002"] and listed["pendingReviews"] == [], listed
        detail = server.tool("finding_get", {"directory": repo, "findingId": "CB-0001"})
        assert detail["finding"]["proposedFix"] == "Use a[i]." and detail["finding"]["line"] == "2", detail

        assessed = server.tool("assess", {"directory": repo, "findingId": "CB-0002", "outcome": "present"})
        assert assessed["state"] == "open" and assessed["assessment"]["actor"] == "codex", assessed

        guard = {"directory": repo, "expectedCheckoutId": listed["checkoutId"], "expectedEpoch": listed["epoch"]}
        one = [{"findingId": "CB-0001", "expectedVersion": versions["CB-0001"]}]
        stale = [{"findingId": "CB-0002", "expectedVersion": versions["CB-0002"]}]  # changed by assess
        assert "NOT resolved" in server.tool("resolve", dict(guard, findings=stale), fails=True)
        server.tool("resolve", dict(guard, expectedCheckoutId="0" * 64, findings=one), fails=True)
        server.tool("resolve", dict(guard, expectedEpoch=guard["expectedEpoch"] + 1, findings=one), fails=True)
        done = server.tool("resolve", dict(guard, findings=one, note="Use a[i]"))
        assert done["results"][0]["resolved"], done
        states = {f["id"]: f["state"] for f in server.tool("findings_list", {"directory": repo, "includeClosed": True})["findings"]}
        assert states["CB-0001"] != "open" and states["CB-0002"] == "open", states

        pending = server.tool("review_start", {"directory": repo, "scope": "snapshot"}, thread="thread-2")
        cancel = {"directory": repo, "requestId": pending["requestId"]}
        server.tool("review_cancel", dict(cancel, confirmed=False), fails=True)
        assert server.tool("review_cancel", dict(cancel, confirmed=True))["cancelled"]

        def footer(cwd):
            reply = server.request("resources/read", {
                "uri": "ui://code-beaver/statusline",
                "_meta": {"com.openai/codex-statusline-state": {"thread": {"workspace": {"cwd": cwd}, "model": {"display_name": "m"}}}},
            })
            tree = json.loads(reply["result"]["contents"][0]["text"])
            return [c["children"][0] for c in tree["children"]]

        assert footer(repo) == ["m", "repo", "1 open finding"], footer(repo)
        assert footer(os.path.join(root, "gone"))[-1] == "Code Beaver unavailable"
        assert "error" in server.request("nope")
    finally:
        server.close()
        subprocess.run([BINARY, "stop"], env=env, stdout=subprocess.DEVNULL)

    # A missing binary is explained, never downloaded.
    home = os.path.join(root, "nobody")
    bare = Server({"HOME": home, "PATH": "/nonexistent"})
    try:
        message = bare.tool("findings_list", {"directory": repo}, fails=True)
        assert "not installed" in message and "install.sh" in message, message
        assert not os.path.exists(os.path.join(home, ".code-beaver"))
    finally:
        bare.close()
    shutil.rmtree(root)
    print("codex MCP server: ok")


if __name__ == "__main__":
    main()
