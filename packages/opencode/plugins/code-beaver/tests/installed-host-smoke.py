"""Read-only smoke test against the installed OpenCode TUI, not Bun's local loader.

Run: npm run test:host -- --session <existing-session-id>
Only opens an existing session, expands the sidebar and opens/closes the panel.
Never sends a prompt, starts a review/fix, or resets retained data.
"""

import argparse
import fcntl
import json
import os
from pathlib import Path
import pty
import re
import select
import struct
import subprocess
import termios
import time
import unicodedata


def screen(data, width=200, height=65):
    cells = [[" "] * width for _ in range(height)]
    row = col = 0
    tokens = re.compile(r"\x1b\].*?(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|.", re.S)
    for token in tokens.findall(data.decode("utf8", errors="replace")):
        if token.startswith("\x1b["):
            command = token[-1]
            args = token[2:-1]
            if args.startswith("?"):
                continue
            values = [int(value) if value.isdigit() else 0 for value in args.split(";")]
            amount = values[0] or 1
            if command in "Hf":
                row = (values[0] or 1) - 1
                col = ((values[1] if len(values) > 1 else 1) or 1) - 1
            elif command == "G":
                col = amount - 1
            elif command in "ABCD":
                row += amount if command == "B" else -amount if command == "A" else 0
                col += amount if command == "C" else -amount if command == "D" else 0
            elif command == "J" and values[0] in (2, 3):
                cells = [[" "] * width for _ in range(height)]
            elif command == "K" and 0 <= row < height:
                start, end = (0, width) if values[0] == 2 else (0, col + 1) if values[0] == 1 else (col, width)
                cells[row][max(0, start):end] = [" "] * max(0, end - max(0, start))
            continue
        if token.startswith("\x1b"):
            continue
        if token == "\r":
            col = 0
        elif token == "\n":
            row += 1
        elif token.isprintable() and not unicodedata.combining(token):
            size = 2 if unicodedata.east_asian_width(token) in "WF" else 1
            if 0 <= row < height and 0 <= col < width:
                cells[row][col] = token
            col += size
    return ["".join(line) for line in cells]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--session", required=True)
    parser.add_argument("--standalone", action="store_true", help="Use a fresh private host; never restart the shared service")
    args = parser.parse_args()
    # Keep the caller's directory. Never create a session implicitly through -s.
    sessions = json.loads(subprocess.check_output(["opencode", "session", "list", "--format", "json", "--max-count", "1000"]))
    if not any(item["id"] == args.session for item in sessions):
        raise SystemExit("Choose an existing top-level session in this checkout")
    plugin = Path(__file__).resolve().parents[1]
    log = Path.home() / ".local/share/opencode/log/opencode.log"
    offset = log.stat().st_size
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 65, 200, 0, 0))
    env = dict(os.environ, TERM="xterm-256color", COLORTERM="truecolor",
               OPENCODE_CLI_CONFIG_CONTENT=json.dumps({"plugins": [str(plugin)], "session": {"sidebar": "auto"}}))
    process = subprocess.Popen(["opencode", *(["--standalone"] if args.standalone else []), "--session", args.session], stdin=slave, stdout=slave, stderr=slave,
                               env=env, start_new_session=True)
    os.close(slave)
    output = bytearray()

    def pump():
        ready, _, _ = select.select([master], [], [], 0.1)
        if not ready:
            return
        try:
            chunk = os.read(master, 65536)
        except OSError:
            return
        output.extend(chunk)
        if b"\x1b[6n" in chunk:
            os.write(master, b"\x1b[1;1R")

    def wait_for(text, sidebar=False):
        deadline = time.monotonic() + 25
        while time.monotonic() < deadline and process.poll() is None:
            pump()
            for y, line in enumerate(screen(output)):
                for needle in (text,) if isinstance(text, str) else text:
                    x = line.find(needle, 150 if sidebar else 0)
                    if x >= 0:
                        return x + 1, y + 1
        visible = "\n".join(line[150:] if sidebar else line for line in screen(output))
        raise AssertionError(f"Installed TUI did not render {text!r}\n{visible}")

    def click(position):
        x, y = position
        os.write(master, f"\x1b[<0;{x};{y}M\x1b[<0;{x};{y}m".encode())

    try:
        position = wait_for(("▸ Code Beaver", "▾ Code Beaver"), sidebar=True)
        if screen(output)[position[1] - 1][position[0] - 1] == "▸":
            click(position)
        wait_for("▾ Code Beaver", sidebar=True)
        # A mounted shell with failing RPC reads is NOT a healthy workspace.
        wait_for(("No open findings", "Not reviewed yet", "Review changes", "reviewing in the chat"), sidebar=True)
        before = "\n".join(line[150:] for line in screen(output))
        had_open = bool(re.search(r"\d+[●▲◆]", before))
        # Observe beyond both the reported ~2-second delay and the 5-second scope poll.
        deadline = time.monotonic() + 6
        while time.monotonic() < deadline and process.poll() is None:
            pump()
        after = "\n".join(line[150:] for line in screen(output))
        if "Workspace unavailable" in after or "Loading workspace" in after:
            raise AssertionError("Workspace failed to stay hydrated after the scope poll")
        if had_open and not re.search(r"\d+[●▲◆]", after):
            raise AssertionError("Open-finding graph disappeared after the scope poll")
        click(wait_for("◨ Panel", sidebar=True))
        wait_for("CODE BEAVER")
        summary_stable = False
        if had_open:
            wait_for("Review summary")
            deadline = time.monotonic() + 6
            while time.monotonic() < deadline and process.poll() is None:
                pump()
            if not any("Review summary" in line[:150] for line in screen(output)):
                raise AssertionError("The chosen summary changed after background scope polling")
            summary_stable = True
        click(wait_for("✕ Close"))
        wait_for("▾ Code Beaver", sidebar=True)
    finally:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
        os.close(master)
    with log.open("rb") as handle:
        handle.seek(offset)
        fresh = handle.read().decode(errors="replace")
    failures = [line for line in fresh.splitlines() if 'message="plugin operation failed"' in line
                and " role=cli" in line and "code-beaver" in line]
    if failures:
        raise AssertionError("Fresh installed-host reconciliation failure: " + "\n".join(failures))
    print(json.dumps({"installed_host": subprocess.check_output(["opencode", "--version"], text=True).strip(),
                       "sidebar": "mounted and expanded", "panel": "mounted and closed",
                       "open_findings_observed": had_open, "observed_after_scope_poll": True,
                       "summary_stable_after_scope_poll": summary_stable,
                       "vendored_runtime": True, "plugin_errors": len(failures)}))


if __name__ == "__main__":
    main()
