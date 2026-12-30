<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/hero-dark.svg">
  <img src="docs/brand/hero.svg" alt="Code Beaver: reviews that outlive the chat. A beaver leans on a stack of findings held by a dam." width="100%">
</picture>

**Capture the evidence. Keep the findings. Follow every fix through.**

[Get started](#get-started) · [How it works](#from-review-to-resolution) · [Customize](#public-core-private-workflow) · [Documentation](#documentation)

**English** · [Français](README.fr.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-102333)](LICENSE)
![Hosts: OpenCode, Orca, Claude Code, Codex, CLI](https://img.shields.io/badge/hosts-OpenCode%20%C2%B7%20Orca%20%C2%B7%20Claude%20Code%20%C2%B7%20Codex%20%C2%B7%20CLI-E77732)

</div>

Code Beaver gives your coding agents a shared review backlog. It captures the code under review,
keeps findings beyond a single conversation, and lets you choose which fixes to plan, dispatch,
defer or verify. Your agents do the investigation and implementation; Code Beaver keeps the
evidence, decisions and follow-through together.

Use it inside **OpenCode**, **Claude Code** or **Codex**, in **Orca's native panel**, or from a
terminal. They all use the same local daemon, so they share findings for the same checkout and branch.

## From review to resolution

```mermaid
flowchart LR
    A[Capture code] --> B[Agent reviews]
    B --> C[Retained findings]
    C --> D[Triage and steer]
    D --> E[Plan or dispatch fixes]
    E --> F[Report and check resolution]
    F --> C
```

| | What you get |
|---|---|
| **Evidence you can return to** | Captured diffs, commit ranges and current-code reviews with source identities and retained reports. |
| **Findings with a lifecycle** | Stable IDs, severity, history, review grouping, your steering, and explicit ignore, defer and resolution actions. |
| **Fixes on your terms** | Select findings and recommended fixes or write your own directions. Dispatch individually, hand a batch to Plan, or request a check. |
| **Visual explanations** | An agent traces the call path; the server reads real source and produces HTML, an editable Excalidraw board and/or Markdown. |
| **One backlog across hosts** | OpenCode, Orca, Claude Code, Codex and the CLI share checkout documents through a local Rust daemon with revision checks. |
| **A core you can make yours** | Public review skills and agents, with private models, permissions, instruction files and optional presentation workflows. |

### A finding is more than a chat message

Inspect its evidence, proposed fix, steering and history. Ask whether it is still present,
apply an available exact patch, request an explanation, or send selected work to an agent.
Export reviews as Markdown reports under `docs/reports/`, in English or French.

An implementer reports a fix after integrating it. A check reassesses the finding against current
code. Worker completion alone does not close it, and a clean new review does not erase older findings.

In OpenCode, **Dispatch to Plan** hands the selected findings, fixes and steering to your configured
planning agent in the existing conversation. The packet goes through hidden request context;
the chat shows a short acknowledgement. Your Plan agent's instructions govern planning and approval.

## Get started

One command (interactive; pick any mix of OpenCode, Orca, and the experimental Claude Code and Codex plugins; no npm token needed):

```sh
curl -fsSL https://raw.githubusercontent.com/Theodagan/code-beaver/main/install.sh | bash
```

It installs the shared daemon in `~/.code-beaver/bin`, registers the OpenCode plugin in
`opencode.json` (server) and the global `cli.json` (TUI), each with a backup next to it and JSONC
comments/trailing commas preserved, and installs the Orca plugin from the Code Beaver catalog. The
Claude Code and Codex plugins are **experimental**: they come from this repository's `dev` branch, and
only when you pick them or pass `--claude`, `--codex` or `--all`. With no terminal to ask on, it
installs for OpenCode and Orca, whichever is on your `PATH`. Non-interactive flags are available:
`install.sh [--opencode] [--orca] [--both] [--claude] [--codex] [--all] [--opencode-source release|npm] [--orca-source catalog|folder] [--approve-orca] [--version vX.Y.Z]`.

**Staying current.** The Orca plugin comes from the catalog in this repository
(`orca plugin catalog add Theodagan/code-beaver`, then `orca plugin install theodagan.code-beaver`),
so Orca updates it itself. The OpenCode plugin follows releases on its own with
`--opencode-source npm` (`@theodagan/code-beaver-opencode@latest`; needs a GitHub token with
`read:packages` in `~/.npmrc`); the default, tokenless release install updates when you rerun the
installer. Both keep the shared daemon at least at their own release, downloading it from the release
when needed. The Claude Code and Codex plugins never download the daemon: rerun the installer to
update it and them.

Install from source instead by cloning the repository, then choose your host:

```sh
git clone https://github.com/Theodagan/code-beaver.git
cd code-beaver
```

### OpenCode

Requires Bun, Node.js and an OpenCode host supporting the **v2 plugin API** used by
`@opencode/plugin` 2.1.0. Standalone operation runs review services and the native explainer
inside the plugin server, without a daemon.

```sh
cd packages/opencode
bun install
```

The plugin registers the `Sherlock`, `debug` and `hound` agents itself, from this package. An agent
file of your own with the same name wins (one without the `Bundled identity` line); keep personal
originals under other names, such as `legacy-Sherlock`.

Merge this into your `opencode.json`, replacing `/absolute/path/to/code-beaver` with your checkout:

```json
{
  "plugins": [
    {
      "package": "/absolute/path/to/code-beaver/packages/opencode/plugins/code-beaver",
      "options": {
        "reviewerId": "Sherlock",
        "planAgent": "plan"
      }
    }
  ]
}
```

Register the TUI half (sidebar, panel, chat cards) in the global `~/.config/opencode/cli.json`,
the only place OpenCode loads terminal plugins from:

```json
{ "plugins": ["/absolute/path/to/code-beaver/packages/opencode/plugins/code-beaver"] }
```

Keep your other plugin entries. Restart OpenCode, select Sherlock and ask it to
review your uncommitted changes, or start a review from the Code Beaver sidebar.

**The daemon.** Every plugin looks for it in `~/.code-beaver/bin/code-beaver` (the installer puts it
there, and the OpenCode and Orca plugins keep it at least at their own release), so all hosts share
one findings pool. From source, build it below and set the `daemonPath` option to
`target/release/code-beaver` (a configured path is never replaced). Shared mode refuses startup when the daemon is unavailable; it
never silently creates an independent findings pool. Standalone storage (`daemon: false`) is an
explicit choice.

[OpenCode installation, options and agent extensions →](packages/opencode/README.md)

### Orca

Requires Rust/Cargo and Orca **1.4.274 or newer** with its plugin CLI available.
Run these commands from the repository root:

```sh
scripts/build-orca.sh
orca plugin install ./packages/orca
```

Orca returns a permission fingerprint. Review the requested capabilities and rerun the install
with the reported `--approve <fingerprint>` argument. Then open the **Code Beaver** panel.

Start a review, choose its scope and reviewer, and inspect the resulting findings in the panel.
The plugin follows your workspace, shows open findings in the status bar and launches agents
for the work you dispatch. `scripts/build-orca.sh` builds the daemon into `packages/orca/bin`; set it
as the plugin's **Daemon path** setting to use that build.

### Claude Code (experimental)

Requires the Claude Code CLI and the daemon, which the installer sets up (`install.sh --claude`). To
add only the plugin:

```sh
claude plugin install code-beaver --marketplace Theodagan/code-beaver@dev
```

Start a new session and type `/beaver` for a pane of open findings with **Fix**, **Check**, **Defer**,
**Ignore** and **Resolve**, or `/beaver review` for a review by a read-only subagent. The status line
shows the number of open findings. Inside Orca, a session can also run the reviews you start from
Orca's panel. The Claude desktop app is not supported yet.

From a clone of the `dev` branch, run `claude --plugin-dir packages/claude`.

[Claude Code commands, permissions and limits →](https://github.com/Theodagan/code-beaver/tree/dev/packages/claude)

### Codex (experimental)

Requires a Codex CLI with plugins (tested with 0.180.0), `python3` 3.9 or newer, and the daemon, which
the installer sets up (`install.sh --codex`). To add only the plugin:

```sh
codex plugin marketplace add Theodagan/code-beaver --ref dev
codex plugin add code-beaver@code-beaver
```

Start a new session and ask it to review your uncommitted changes, list the open findings or fix one.
Codex's sandbox blocks the daemon's socket, so the plugin reaches it through a small local MCP server
that runs outside the sandbox. An optional `/statusline` provider shows the number of open findings.

[Codex skills, tools and status line →](https://github.com/Theodagan/code-beaver/tree/dev/packages/codex)

### CLI and other agents

Build the daemon/CLI and put `target/release/code-beaver` on your `PATH`:

```sh
cargo build --release
```

From a reviewed checkout:

```sh
code-beaver findings
code-beaver finding CB-0003
code-beaver resolve CB-0003 --note "Guarded the index and added a regression test"
code-beaver assess CB-0003 absent --note "Removed in a later commit"
code-beaver status
code-beaver help
```

Agents can read briefs, publish review reports, inspect findings and report resolutions through
the CLI. The daemon starts on demand; it does not run a model itself.

## Public core, private workflow

The public OpenCode package includes eight Code Beaver skills, the Sherlock/debug/hound agent
fleet, brainstorming, Orca diagnostics and permission-recovery support.

Keep model choices in native `agents` entries. Add permissions and private instructions through
the Code Beaver plugin entry's `options`, without copying the public prompt:

```json
{
  "agents": {
    "Sherlock": {
      "permissions": [{ "action": "skill", "resource": "my-private-skill", "effect": "allow" }],
      "instructions": ["~/.config/opencode/instructions/sherlock-personal.md"]
    }
  }
}
```

Rules are appended after the agent's own, so they override its catch-alls (native
`agents.<id>.permissions` do not: OpenCode merges them before Markdown agent rules). Instruction
files extend only the named agent's model context and load at plugin startup.

Plannotator, standalone visual-explanation workflows and other personal skills remain separately
installed and privately configured. The public plugin's native finding Explain needs no external
review provider. OpenCode Explain requests bind publication to the finding version, reset epoch,
checkout and current-source fingerprint; stale requests must be prepared and investigated again.
Generated outputs identify their source as current checkout code.

## Local state, shared context

```text
OpenCode plugin ─────┐
Orca plugin ─────────┤
Claude Code plugin ──┼── local Unix socket ── Rust daemon ── SQLite
Codex plugin ────────┤                       checkout + branch
Agent / CLI ─────────┘

OpenCode standalone: plugin server ── OpenCode storage
```

- **Local persistence.** The daemon stores findings and retained evidence locally. Your configured
  agents and model providers govern where review inputs are processed.
- **Checkout and branch scope.** Different worktrees keep separate findings. Hosts share data
  when they resolve to the same checkout and branch and use the same daemon environment.
- **Bounded retention.** Default retention is 30 days for findings/evidence and 15 days for review
  views, configurable per checkout. The daemon exits after 30 idle minutes by default.
- **Explicit storage mode.** OpenCode requires the daemon by default. Use `daemon: false` for
  standalone storage; existing standalone records are not automatically imported into the daemon.

Daemon data lives in `~/Library/Application Support/code-beaver/` on macOS and
`$XDG_DATA_HOME/code-beaver/` on Linux. `CODE_BEAVER_HOME` overrides the data location;
`CODE_BEAVER_SOCKET` overrides the socket. Keep these consistent between hosts.

## Try it in isolation

The local sandbox gives OpenCode separate config, sessions and caches while sharing the daemon
with Orca. It opens a demo project with a seeded review so you can explore the UI before running
a reviewer:

```sh
scripts/opencode-sandbox.sh
scripts/opencode-sandbox.sh /path/to/your/project
```

For a separate container, including its own daemon:

```sh
scripts/opencode-docker.sh
scripts/opencode-docker.sh /path/to/your/project
```

Both accept `--host-auth` to explicitly copy your OpenCode provider logins into the test environment.
See the [functional testing guide](docs/functional-testing.md) for cross-host and live workflow checks.

## Documentation

| Guide | Start here for |
|---|---|
| [OpenCode](packages/opencode/README.md) | Installation, settings, skills and private agent extensions |
| [Claude Code](https://github.com/Theodagan/code-beaver/tree/dev/packages/claude) (experimental) | The `/beaver` pane, the read-only reviewer and Orca companion mode |
| [Codex](https://github.com/Theodagan/code-beaver/tree/dev/packages/codex) (experimental) | Skills, the MCP server and the status line |
| [Functional testing](docs/functional-testing.md) | Sandbox, Docker and live host workflows |
| [Daemon protocol](docs/protocol.md) | Local RPC methods and integration contracts |
| [OpenCode architecture](packages/opencode/plugins/code-beaver/src/README.md) | Services, ports, adapters and UI structure |

## Development

Use Rust/Cargo, Bun, Node.js and Orca's CLI to run the full validation pipeline:

```sh
scripts/check.sh
```

It includes `scripts/opencode-install-e2e.py`, which packs the OpenCode plugin, runs the real
installer on an isolated OpenCode home, checks effective agent permissions on a private server and
that the server and TUI halves load in a real terminal. Set `CB_E2E_MODEL=provider/model` to add a
live Sherlock turn (it uses your provider logins and deletes its session).

| Directory | Responsibility |
|---|---|
| `crates/cb-core` | Domain types, findings, reviews, reports and dispatch |
| `crates/code-beaver` | Daemon, Git capture, SQLite storage and CLI |
| `packages/opencode` | Native agents, review skills, server services and terminal UI |
| `packages/orca` | Native panel, workspace integration and agent launching |
| `packages/claude` (`dev` branch) | Experimental Claude Code mod: findings pane, reviewer subagent and skills |
| `packages/codex` (`dev` branch) | Experimental Codex plugin: MCP server and skills |

Bug reports and contributions are welcome. Include the host/version, review scope and a minimal
reproduction; use the isolated demo when possible, and redact private code or credentials from logs.

## License

[MIT](LICENSE).
