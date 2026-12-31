# Code Beaver for Codex

Review code, keep the findings and report fixes from Codex. The plugin is a thin client of the local
Code Beaver daemon, so findings are the same ones OpenCode, Orca and the CLI show for that checkout
and branch.

## Install

Requirements: a Codex CLI with plugins (tested with 0.180.0), `python3` (3.9 or later) on `PATH`, and
the `code-beaver` binary.

```sh
codex plugin marketplace add Theodagan/code-beaver --ref dev
codex plugin add code-beaver@code-beaver
```

Start a new Codex session afterwards.

The plugin looks for the binary in this order and never downloads it:

1. `CODE_BEAVER_BIN`, if set;
2. `~/.code-beaver/bin/code-beaver`, where the [installer](../../install.sh) puts it;
3. `code-beaver` on `PATH` (for example `cargo build --release`, then add `target/release`).

`CODE_BEAVER_HOME`, `CODE_BEAVER_SOCKET` and `CODE_BEAVER_ACTOR` (default `codex`) are passed
through to the plugin when set in Codex's environment.

## Use

Ask in plain words, or name a skill:

| Skill | Ask for |
|---|---|
| `code-beaver-review` | "Review my uncommitted changes", a branch, a commit range, or the code as it is |
| `code-beaver-findings` | "What findings are open?", "Is CB-0003 still there?" |
| `code-beaver-resolve` | "Fix CB-0003"; reports it resolved once the fix is in this checkout |

The Codex session does the reviewing itself; the daemon runs no model. A finished worker or a green
build never resolves a finding. Ignoring, deferring, reopening and steering stay with you, in the
Orca or OpenCode panel.

## Why an MCP server

Codex runs shell commands in a sandbox that blocks the daemon's Unix socket, in both `read-only` and
`workspace-write`, and a daemon cannot be started from inside it. Running `code-beaver` from a Codex
shell therefore fails with `Operation not permitted` unless the sandbox has network access or you
approve the command to run outside it.

MCP servers run outside the sandbox, so the plugin ships a small one (`mcp/server.py`). Note what
that means: its tools work even in a `read-only` session and write to the Code Beaver store. It
exposes no operation that writes to your checkout (no patch apply, export or deferral).

| Tool | Daemon method |
|---|---|
| `findings_list`, `finding_get` | `state.get`, `finding.get` |
| `review_start`, `review_brief`, `review_source`, `review_publish` | `review.start` + `review.launched`, `review.brief`, `review.source`, `review.publish` |
| `review_cancel` | `review.cancel` (Codex asks you first; `codex exec` refuses it) |
| `resolve`, `assess` | `finding.resolve`, `finding.assess` |

## Status line (optional)

Run `/statusline`, choose **Choose a status line provider**, then **Code Beaver findings**. It shows
the model, folder, context use and open findings. It **replaces** Codex's built-in footer; choose
**Default status line** to go back. The count refreshes about every 15 seconds, and while it is shown
it keeps the daemon from idling out.

## Test

```sh
cargo build --release
python3 packages/codex/test/test_mcp.py
```

It runs the MCP server against its own daemon in a temporary directory.
