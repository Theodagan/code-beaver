# Code Beaver for Claude Code

Code Beaver's findings and reviews inside Claude Code. It is a thin client: the local
[daemon](../../docs/protocol.md) stays the only store and the owner of every rule, so findings are
the same ones OpenCode, Orca and the CLI show for this checkout and branch.

## Install

```
/plugin install code-beaver --marketplace Theodagan/code-beaver@dev
```

It needs the `code-beaver` binary. The plugin looks for `~/.code-beaver/bin/code-beaver` (where
Code Beaver's installer puts it), then `code-beaver` on `PATH`; the **Code Beaver binary** option
overrides both. It never downloads anything. To get the binary, run the
[installer](../../README.md#get-started), or build it with `cargo build --release`.

From a clone: `claude --plugin-dir packages/claude`.

## What you get

| | |
|---|---|
| `/beaver` | A pane of open findings, High first, and each one in detail |
| Status line | The number of open findings |
| **Fix** | Sends the daemon's fix prompt (with your steering) to this session and records the dispatch |
| **Check** | A read-only subagent records whether the problem is still there |
| **Defer**, **Ignore**, **Resolve** | Your triage, with an optional note; Defer writes `docs/issues/` |
| **Review**, `/beaver review [scope] [focus]` | A read-only reviewer subagent publishes a review. Scopes: `uncommitted` (default), `all-vs-base`, `committed-vs-base`, `snapshot` |
| Skills `code-beaver:review`, `:findings`, `:resolve` | The same work from the chat, through the CLI, with no UI |

Every write carries the version, reset epoch and checkout it was drawn from. A refused write shows
the daemon's own reason. A finished turn or subagent settles its task, never a finding: a finding is
resolved only when you press Resolve or an agent reports a fix it integrated.

The pane follows the daemon's `state.changed` events (through `nc -U`), so changes made in another
host appear without polling. While a session is open this keeps the daemon from idling out.

## The read-only reviewer

`code-beaver:reviewer` has `Read`, `Glob`, `Grep` and `Bash`. A `tool.call` hook limits its shell to
one `code-beaver` `review brief|source|publish`, `finding`, `findings` or `assess` command, or `grep`
/ `ls`, with no pipes, redirections or chaining. The hook is what enforces this: with mods turned off,
the reviewer is read-only by instruction alone.

The plugin grants no permissions. In auto mode the reviewer's commands are judged like any other. In
a mode that asks, you are prompted for them. A headless run that cannot ask refuses the publish (a
`Bash(<binary>:*)` allow rule does not cover its heredoc), and the review is marked failed.

## Limits

- The mod runs commands on your machine through `$.process`, which only the CLI offers: the desktop
  app is not supported yet.
- The pane loses the keyboard when a permission dialog takes it; press Ctrl+X Tab to return.
- Steering text, fix choice, applying patches, explainers, exports and review management are not in
  the pane yet. The CLI and the other hosts have them.

## Orca companion

Orca's Code Beaver panel does not run reviewers itself: it sends each review to a companion host.
A Claude Code session is one (listed as `claude · Sherlock`) while both of these hold, the same
rule as the OpenCode plugin's:

- Orca's Code Beaver plugin is enabled, and
- the session runs inside Orca (its terminal or its chat), or Orca has this checkout open as a
  workspace.

The pane then says "Runs reviews started in Orca". A review started there is claimed by one
session and run by the read-only reviewer subagent, with the model picked in Orca if any. Reviews
queued while nobody served are picked up. A failed start is reported to Orca and never relaunched.
The **Orca companion** option turns this off.

How it differs from OpenCode:

- A mod cannot open a session, so the reviewer is a subagent of your open session, and Orca offers
  no "run in an existing session" or "open the reviewer's session" for it.
- Its commands follow this session's permission mode: in a mode that asks, the review waits for
  your answer in this session.
- A one-off `claude -p` run never serves.
- Some Orca panel texts still name OpenCode only.

With both an OpenCode and a Claude Code companion connected, pick the reviewer in Orca's launch form.

## Development

```sh
claude plugin validate packages/claude   # manifest, hooks and types
claude plugin test packages/claude       # guard, pane and companion against a stand-in daemon
```
