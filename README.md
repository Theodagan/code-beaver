# Code Beaver

Retained code reviews and findings for every coding agent.

Code Beaver captures exactly what a review is about (a diff, a commit range, or the code as it is),
hands it to a reviewer agent, and keeps what the reviewer finds as **findings** that survive the
conversation: you triage them, steer the fix, send them to agents, and they are marked resolved
when the fix lands. Reviews are named, grouped and dissolved when nothing in them is open.

It is made of a small daemon and thin host plugins:

```
             ┌──────────── code-beaver (Rust daemon + CLI) ───────────┐
             │ store: SQLite (one JSON document per checkout + branch) │
             │ git capture · report validation · findings · dispatch   │
             └───────▲───────────────────────▲─────────────────▲───────┘
      JSON-RPC over  │ a Unix socket (0600)  │                 │ `code-beaver` CLI
             ┌───────┴────────┐      ┌───────┴──────┐   ┌──────┴────────────────┐
             │ Orca plugin    │      │ (opencode    │   │ any agent: reads its   │
             │ panel + worker │      │  plugin: later)  │ brief, publishes, fixes │
             └────────────────┘      └──────────────┘   └────────────────────────┘
```

- **The daemon** owns all state. It starts on demand, uses ~4–5 MB of memory, wakes the CPU
  zero times while idle, and exits after 30 idle minutes. macOS first; Linux supported.
- **Host plugins** do only what their host can: Orca launches agents, follows the focused
  workspace, shows the panel and status bar.
- **Agents need nothing installed** besides the `code-beaver` binary: their prompt tells them
  which command prints their instructions and how to publish or resolve.

## Install (from source)

```sh
cargo build --release                      # target/release/code-beaver
scripts/build-orca.sh                      # also copies it into packages/orca/bin/
orca plugin install ./packages/orca        # prints a fingerprint; re-run with --approve <it>
```

The Orca plugin looks for the daemon in its `bin/` folder, then the `daemonPath` setting, then `PATH`.

## Using it

In Orca, open the **Code Beaver** panel:

1. **New review…**: pick what to review (changes vs base, uncommitted, commits, a range, or
   the code as it is), preview the captured files, choose the reviewer agent, start.
2. The reviewer runs in a terminal of the focused workspace and publishes its report; findings
   appear in the panel and the status bar.
3. Open a finding to read the problem, code, fix and log in tabs; write your own steering;
   **Dispatch** it from the dock at the foot of the finding, or a whole review (its open
   findings, or the ones you tick) from the dock at the foot of its section: one agent per
   finding, one planning them all, or a check, optionally in a new worktree;
   ignore, defer it to `docs/issues/`, or mark it resolved. Ask an agent to **check if it is
   still present**, apply the reviewer's **exact patch** when there is one, copy it, or
   **explain** it visually (an agent traces the call path; Code Beaver shows the real code,
   a flowchart and the fix, and writes a page and an Excalidraw board).
4. Each review can be renamed, dissolved, or **exported** as a Markdown report (English or
   French) under `docs/reports/`.

Commands (palette; the status bar item runs the first): `Code Beaver: open`, `New review`,
`Review uncommitted changes now`, `Next open finding`.

From a terminal:

```sh
code-beaver findings                 # open findings of this checkout
code-beaver finding CB-0003          # one in full
code-beaver resolve CB-0003 --note "guarded the index; added a test"
code-beaver assess CB-0003 absent --note "removed in a later commit"   # check, don't fix
code-beaver status                   # the daemon (starts it if needed)
code-beaver help
```

## Data

- macOS: `~/Library/Application Support/code-beaver/` · Linux: `$XDG_DATA_HOME/code-beaver/`
  (`CODE_BEAVER_HOME` overrides). Findings are scoped to a checkout directory **and** its branch.
- Retention: findings and evidence 30 days, review views dissolve after 15 days (per checkout settings).
- Nothing leaves your machine. The daemon never runs a model; reviewers and fixers are your agents.

## Functional testing

`docs/functional-testing.md` is the checklist. The opencode plugin runs isolated from your own
opencode, on this machine (shares the daemon with Orca, so companion mode works):

```sh
scripts/opencode-sandbox.sh --host-auth          # first run: copies your opencode logins
scripts/opencode-sandbox.sh ~/code/my-app        # your project instead of the demo
```

## Try the opencode plugin in Docker

`scripts/opencode-docker.sh` runs opencode 2 with this repository's plugin in a container, with
its own config, agents, sessions and daemon, so it never touches your opencode setup:

```sh
scripts/opencode-docker.sh                       # a demo project with bugs to review
scripts/opencode-docker.sh ~/code/my-app         # your project, mounted at /work
scripts/opencode-docker.sh --host-auth           # reuse this machine's opencode logins
scripts/opencode-docker.sh --rebuild             # optional: every launch now checks source changes
```

## Development

```sh
scripts/check.sh      # unit tests, daemon/CLI end-to-end, Orca plugin render + worker test
```

- `crates/cb-core`: the domain (no IO): checkout document, findings, reviews, report format, dispatch.
- `crates/code-beaver`: daemon, git, SQLite, CLI.
- `packages/orca`: the Orca plugin (`src/worker.ts`, `src/panel.tsx`, `src/protocol.ts`).
- `docs/protocol.md`: the daemon's methods.

## License

MIT
