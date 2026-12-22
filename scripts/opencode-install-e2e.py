#!/usr/bin/env python3
"""End-to-end test of the OpenCode install path, against the real `opencode` on this machine.

Packs packages/opencode, runs the real install.sh on an isolated OpenCode home (its own config,
data, state and cache) that starts from a legacy local registration, then checks:

  1. the written configuration: opencode.json entry, instruction, cli.json TUI entry, agent links,
     preserved options, standalone storage, and that a second install changes nothing;
  2. effective agent permissions from `opencode debug agents` (private server): Sherlock may
     resolve, private `agents` rules win, review tools reach Markdown agents, excluded primary
     agents keep only the resolution pair, excluded subagents get nothing;
  3. both plugin halves load in a real terminal (server and TUI), with no plugin failure;
  4. optional (CB_E2E_MODEL=provider/model): one live Sherlock turn sees a private instruction.
     It uses your real OpenCode data for provider logins and deletes the session afterwards.

Never touches your own configuration. Run: scripts/opencode-install-e2e.py [--keep]
"""

import argparse
import fcntl
import json
import os
import pty
import re
import select
import shutil
import struct
import subprocess
import sys
import tempfile
import termios
import time
from fnmatch import fnmatchcase
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PKG = ROOT / "packages" / "opencode"
REVIEW_TOOLS = [
    "code_beaver_findings_get",
    "code_beaver_review_source",
    "code_beaver_review_capture",
    "code_beaver_review_publish",
    "code_beaver_explain_publish",
    "code_beaver_explain_prepare",
    "code_beaver_resolve",
]
MARKER = "E2E private section marker"
failures = []


def check(condition, message):
    print(("ok    " if condition else "FAIL  ") + message)
    if not condition:
        failures.append(message)


def run(cmd, env, cwd, timeout=240):
    return subprocess.run(cmd, env=env, cwd=cwd, capture_output=True, text=True, timeout=timeout)


def jsonc(path):
    text = re.sub(r"^\s*//.*$", "", Path(path).read_text(), flags=re.M)
    return json.loads(re.sub(r",(\s*[}\]])", r"\1", text))


def decide(rules, action, resource="*"):
    effect = "unset"
    for rule in rules:
        if fnmatchcase(action, rule["action"]) and fnmatchcase(resource, rule["resource"]):
            effect = rule["effect"]
    return effect


def agent_md(mode):
    return f"---\ndescription: e2e {mode} agent\nmode: {mode}\npermissions:\n  - action: \"*\"\n    resource: \"*\"\n    effect: deny\n---\n\nE2E agent.\n"


def free_port():
    import socket
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def settled_agents(env, cwd, timeout=60):
    """Agents as a running private server reports them once plugin edits have settled.

    A one-shot `debug agents --standalone` can snapshot agents before plugins finish setup; a
    session never sees that state, so wait until two consecutive listings agree.
    """
    port = free_port()
    env = {**env, "OPENCODE_SERVER_PASSWORD": "code-beaver-e2e", "OPENCODE_PASSWORD": "code-beaver-e2e"}
    server = subprocess.Popen(["opencode", "serve", "--hostname", "127.0.0.1", "--port", str(port)], env=env, cwd=cwd,
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        previous, end = None, time.time() + timeout
        while time.time() < end:
            time.sleep(2)
            result = run(["opencode", "debug", "agents", "--server", f"http://127.0.0.1:{port}"], env, cwd, timeout=60)
            if result.returncode != 0:
                continue
            listed = {a["id"]: a for a in json.loads(result.stdout)}
            granted = any(r["action"].startswith("code_beaver_") for a in listed.values() for r in a["permissions"]
                          if a.get("id") not in ("Sherlock", "debug", "hound"))
            if granted and listed == previous:
                return listed
            previous = listed
        return previous or {}
    finally:
        server.terminate()
        server.wait(timeout=20)


def terminal_logs(env, cwd, seconds=25):
    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(cwd)
        os.execvpe("opencode", ["opencode", "--standalone", "--print-logs", "--log-level", "debug"], env)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 50, 200, 0, 0))
    out, end = b"", time.time() + seconds
    while time.time() < end:
        ready, _, _ = select.select([fd], [], [], 0.5)
        if ready:
            try:
                out += os.read(fd, 65536)
            except OSError:
                break
    os.kill(pid, 9)
    os.waitpid(pid, 0)
    return re.sub(r"\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07", "", out.decode("utf8", "replace"))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--keep", action="store_true", help="keep the temporary OpenCode home")
    args = parser.parse_args()
    if not shutil.which("opencode"):
        sys.exit("opencode is not installed")

    version = json.loads((PKG / "package.json").read_text())["version"]
    work = Path(tempfile.mkdtemp(prefix="cb-install-e2e-"))
    config, cb_home, assets, project = work / "config" / "opencode", work / "cb", work / "assets", work / "project"
    scratch = work / "tmp"
    for d in (config / "agents", assets, project, scratch):
        d.mkdir(parents=True)
    env = {
        **os.environ,
        "XDG_CONFIG_HOME": str(work / "config"),
        "XDG_DATA_HOME": str(work / "data"),
        "XDG_STATE_HOME": str(work / "state"),
        "XDG_CACHE_HOME": str(work / "cache"),
        "CODE_BEAVER_HOME": str(cb_home),
        "CODE_BEAVER_ASSET_DIR": str(assets),
        "TMPDIR": str(scratch),
        "TERM": "xterm-256color",
    }
    subprocess.run(["git", "init", "-q"], cwd=project, check=True)
    try:
        print(f"== pack {version}")
        subprocess.run(["npm", "pack", "--silent", "--pack-destination", str(assets)], cwd=PKG, check=True,
                       capture_output=True)

        # A user upgrading from a local checkout registration, with private settings.
        personal = work / "personal.md"
        personal.write_text(f"# {MARKER}\n\nThis section exists only in the private file.\n")
        (config / "opencode.json").write_text(json.dumps({
            "$schema": "https://opencode.ai/config.json",
            "plugins": [{"package": "./plugins/code-beaver", "options": {
                "toolGrantExclude": ["lead-x", "helper-x"],
                "agents": {"Sherlock": {
                    "instructions": [str(personal)],
                    "permissions": [{"action": "skill", "resource": "e2e-private-skill", "effect": "allow"}],
                }},
            }}],
        }, indent=2) + "\n")
        (config / "cli.json").write_text('{\n  // terminal plugins\n  "plugins": ["./plugins/code-beaver"]\n}\n')
        for name, mode in (("lead", "primary"), ("lead-x", "primary"), ("helper-x", "subagent")):
            (config / "agents" / f"{name}.md").write_text(agent_md(mode))

        print("== install (official install.sh)")
        install = ["bash", str(ROOT / "install.sh"), "--opencode", "--agents", "--scope", "global", "-y",
                   "--version", f"v{version}"]
        result = run(install, env, project)
        check(result.returncode == 0, f"installer exits 0 ({result.stderr.strip()[-300:]})")
        pkg_path = str(cb_home / "opencode")
        data = jsonc(config / "opencode.json")
        entry = data["plugins"][0]
        check(entry["package"] == pkg_path, "opencode.json entry points at the install")
        check(entry["options"].get("daemon") is False, "upgraded entry gets standalone storage")
        check(entry["options"]["toolGrantExclude"] == ["lead-x", "helper-x"] and "agents" in entry["options"],
              "existing plugin options are preserved")
        check(f"{pkg_path}/instructions/code-beaver-resolution.md" in data.get("instructions", []),
              "resolution instruction registered")
        cli = jsonc(config / "cli.json")
        check(cli["plugins"] == [pkg_path], "cli.json TUI entry repointed in place")
        check("// terminal plugins" in (config / "cli.json").read_text(), "cli.json comments kept")
        for name in ("Sherlock", "debug", "hound"):
            link = config / "agents" / f"{name}.md"
            check(link.is_symlink() and link.resolve().parent == (cb_home / "opencode" / "agents").resolve(),
                  f"agents/{name}.md links into the install")

        before = {p: (config / p).read_text() for p in ("opencode.json", "cli.json")}
        result = run(install, env, project)
        check(result.returncode == 0 and all((config / p).read_text() == t for p, t in before.items()),
              "a second install changes nothing")
        check(not any(scratch.iterdir()), "the installer leaves no temporary files")

        print("== effective permissions (opencode debug agents, settled private server)")
        agents = settled_agents(env, project)
        check(bool(agents), "a private server lists the agents")
        rules = lambda agent_id: agents.get(agent_id, {}).get("permissions", [])
        sherlock = rules("Sherlock")
        check(decide(sherlock, "code_beaver_resolve") == "allow", "Sherlock may resolve findings")
        check(decide(sherlock, "code_beaver_findings_get") == "allow", "Sherlock may read findings")
        check(decide(sherlock, "skill", "e2e-private-skill") == "allow", "private agents rule beats Sherlock's catch-all")
        check(decide(sherlock, "skill", "e2e-other-skill") == "deny", "Sherlock's catch-all still denies the rest")
        check(all(decide(rules("lead"), t) == "allow" for t in REVIEW_TOOLS), "Markdown primary agent gets every review tool")
        check(decide(rules("lead-x"), "code_beaver_resolve") == "allow"
              and decide(rules("lead-x"), "code_beaver_findings_get") == "allow"
              and decide(rules("lead-x"), "code_beaver_review_capture") == "deny",
              "excluded primary agent keeps only the resolution pair")
        check(all(decide(rules("helper-x"), t) == "deny" for t in REVIEW_TOOLS), "excluded subagent gets no Code Beaver tool")
        check(decide(rules("build"), "code_beaver_resolve") == "allow", "native build agent may resolve")
        check(agents.get("hound", {}).get("mode") == "subagent" and agents.get("debug", {}).get("mode") == "subagent",
              "bundled hound and debug are registered")

        print("== terminal load (server and TUI)")
        logs = terminal_logs(env, project)
        check(re.search(rf"loading plugin\" id={re.escape(pkg_path)} entrypoint=\S+/server\.ts", logs) is not None,
              "server half loads from the install")
        check(re.search(rf"stage=setup[^\n]*plugin=code-beaver-tui target={re.escape(pkg_path)}", logs) is not None,
              "TUI half is set up from the install")
        failed = sorted(set(re.findall(r'plugin operation failed[^\n]*?error="([^"]{0,160})', logs)))
        check(not failed, f"no plugin failure {failed}")

        model = os.environ.get("CB_E2E_MODEL")
        if model:
            print(f"== live Sherlock turn ({model})")
            live = {k: v for k, v in env.items() if k not in ("XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME")}
            prompt = (f"Answer only from your system instructions, no tools. Reply on one line: E2E=<yes|no> FAKE=<yes|no>; "
                      f"yes only if your instructions contain a heading '{MARKER}' (E2E) or 'Quantum routing' (FAKE).")
            result = run(["opencode", "run", "--standalone", "--archived", "--format", "json", "--agent", "Sherlock",
                          "-m", model, prompt], live, project, timeout=300)
            text = result.stdout
            check("E2E=yes" in text and "FAKE=no" in text, "Sherlock sees the private instruction file (and only it)")
            sessions = sorted(set(re.findall(r'"sessionID":"(ses_[^"]+)"', text)))
            deleted = [run(["opencode", "session", "delete", s, "--standalone"], live, project).returncode == 0
                       for s in sessions]
            check(bool(sessions) and all(deleted), f"live test session deleted ({len(sessions)})")
    finally:
        if args.keep:
            print(f"kept {work}")
        else:
            shutil.rmtree(work, ignore_errors=True)

    print(f"opencode install e2e: {'FAILED (' + str(len(failures)) + ')' if failures else 'all checks passed'}")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
