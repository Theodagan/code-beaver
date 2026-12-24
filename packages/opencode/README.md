<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../docs/brand/logo-dark.svg">
  <img src="../../docs/brand/logo-light.svg" alt="Code Beaver" width="420">
</picture>

# Code Beaver for opencode

Captured code reviews and retained findings inside opencode: the sidebar, the review panel,
chat finding cards, dispatch of fixes to agents, the `code_beaver_*` tools and the Code Beaver
skills. The plugin server runs reviews, finding operations and native explainers on its own.
By default it uses the [Code Beaver daemon](../../README.md), so opencode, Orca and the CLI share
one findings pool per checkout and branch. The installer puts the daemon in
`~/.code-beaver/bin/code-beaver`, the one place both plugins look first. `daemon: false` selects
standalone OpenCode storage explicitly (findings are then not shared).

## What is here

```
plugins/code-beaver/    the opencode plugin (server: tools, RPC, companion; TUI: sidebar, panel, chat cards)
plugins/shared/         UI kit, dispatch runner and kernel it is built on
plugins/orca-workers/   read-only Orca worker progress (the dispatch tool's watch view)
lib/                    shared writers (deferred issues, safe worktree paths)
skills/                 the Code Beaver skills, registered by the plugin
agents/                 Sherlock and its direct investigation helpers
instructions/           the resolution guidance agents follow after fixing a finding
opencode.example.json   what to add to your opencode configuration
```

## Install (GitHub Packages)

One command (recommended — no npm token needed):

```sh
curl -fsSL https://raw.githubusercontent.com/Theodagan/code-beaver/main/install.sh | bash
```

It installs the plugin under `~/.code-beaver/opencode` and the shared daemon in
`~/.code-beaver/bin/code-beaver`, and registers the plugin in both OpenCode files:
`opencode.json` (the server half) and the global terminal config `~/.config/opencode/cli.json`
(the TUI half: sidebar, panel and chat cards; OpenCode loads terminal plugins only from there).
An existing Code Beaver entry is repointed in place with its options kept; an entry with
`daemon: false` keeps standalone storage, and the installer says so. To update, run the
installer again; it stops a running daemon so the next request starts the new one.

**Following releases automatically.** `install.sh --opencode --opencode-source npm` registers
`@theodagan/code-beaver-opencode@latest` instead; OpenCode fetches new releases itself. GitHub
Packages needs a classic token with `read:packages` in `~/.npmrc`:

```
@theodagan:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=<token>
```

**What the plugin brings itself**, whatever the source:
- the `Sherlock`, `debug` and `hound` agents (an agent file of your own with the same name and no
  `Bundled identity` line wins; links made by earlier installers are removed and replaced);
- the finding-resolution instruction, added to every request (earlier installers listed it under
  `instructions`; the installer removes that entry);
- the shared daemon at least at its own release: when `~/.code-beaver/bin/code-beaver` is missing
  or older it downloads the matching release and stops the older daemon (never downgrades; skipped
  when `daemonPath` is set or `daemon: false`).

Or register the package by hand (see `opencode.example.json` for the full options shape):

```json
{
  "instructions": [
    "<path-to-node_modules>/@theodagan/code-beaver-opencode/instructions/code-beaver-resolution.md"
  ],
  "plugins": [
    "@theodagan/code-beaver-opencode"
  ]
}
```

and register the TUI half in `~/.config/opencode/cli.json`:

```json
{ "plugins": ["@theodagan/code-beaver-opencode"] }
```

Install Sherlock and its bundled direct helpers as native OpenCode agents (optional; project-local install shown):

```sh
cd node_modules/@theodagan/code-beaver-opencode
bun run agents:install          # or with --dry-run first
```

The installer honors `XDG_CONFIG_HOME`, refuses conflicting files, and never edits your JSON configuration.
The public identities are `Sherlock`, `debug`, and `hound`; it refuses to overwrite existing agents
(rename personal definitions to `legacy-*` names first if you want to retain them).

For local development / from source, use the repo path as the plugin `package` and run `bun install` in `packages/opencode`.

The plugin looks for the daemon in `daemonPath` when set, then `~/.code-beaver/bin/code-beaver`
(`$CODE_BEAVER_HOME/bin` when that is set), then `PATH`, `~/.cargo/bin`, `/opt/homebrew/bin`,
`/usr/local/bin` and a build of this repository. Without the installer, build it
(`cargo build --release`) and copy `target/release/code-beaver` to `~/.code-beaver/bin/`.
Standalone OpenCode needs no daemon (`daemon: false`).

Restart OpenCode after changing the configuration. The daemon connection is selected at startup; when
connected, all services use the shared checkout store. A connection failure is reported rather than
silently switching stores. Storage mode never changes implicitly; reload after changing modes.

> The one-command installer patches `opencode.json` and `cli.json` losslessly (JSONC comments and
> trailing commas are preserved) and writes a `.code-beaver-backup` next to each file before changing it.

Existing OpenCode findings are not imported into the daemon. A clean break is supported; the package
neither migrates nor deletes your old records automatically.

## Options

| Option | Default | |
|---|---|---|
| `findingRetentionDays` | 30 | Days findings and evidence are kept |
| `toolGrantExclude` | `[]` | Agents that do not get the Code Beaver review tools. Visible primary agents still get `code_beaver_findings_get` and `code_beaver_resolve`, so any agent that implements a fix can report it; an explicit rule in the agent wins |
| `daemonPath` | discovery | Explicit binary path; an invalid path is an error, never a fallback to another binary |
| `daemon` | `true` | Requires sharing; `false` selects standalone storage; a string specifies the binary path |
| `explainerOutputs` | `["html", "excalidraw"]` | Native explainer files; also supports `markdown` |
| `agents` | `{}` | Agent ID → `{ permissions, instructions }` private extensions (see below) |
| `agentInstructions` | `{}` | Agent ID → ordered private instruction file paths (same as `agents.<id>.instructions`) |

Checkout settings override JSON defaults. Display preferences merge per field; roles, model
provider restrictions, report language and companion requests all read the same effective defaults.
JSON defaults are never copied into stored checkout preferences.

Finding Explain requests expire after 30 minutes and pin the checkout, reset epoch, finding
version and current-source fingerprint. Publication requires the brief's `requestID`; stale
requests must be prepared and investigated again. Outputs label source frames as current
checkout code, distinct from historical review evidence. Plannotator is a separate private
presentation workflow and is not required by the public plugin.

## Sherlock

`Sherlock` preserves Sherlock's read-first investigation, review/audit distinction,
brainstorming, evidence requirements, and requested documentation under `docs/`. It owns its
conclusions and hands source changes to Build and detailed implementation plans to Plan.
Captured reviews, findings links, the panel, and finding Explain publication remain in Code Beaver.

Only the retained direct helpers `debug` and `hound` are bundled;
native `explore` supplies broad codebase mapping.
Required investigation and native finding-explanation skills are registered by this plugin. This package
does not install other plugins, commands, account settings, or a personal OpenCode configuration.
Orca browser diagnostics require Orca; web integrations require their connected services.

Agent definitions contain no model pins or personal filesystem grants. Extend them in two places:

- **Models, steps and other scalar fields:** OpenCode's native `agents` map in `opencode.json(c)`.
- **Permission rules and private instructions:** the plugin's `agents` option.

```json
{
  "agents": {
    "Sherlock": { "model": "your-provider/your-model", "steps": 80 },
    "hound": { "model": "your-provider/your-research-model" }
  },
  "plugins": [
    {
      "package": "@theodagan/code-beaver-opencode@latest",
      "options": {
        "agents": {
          "Sherlock": {
            "permissions": [{ "action": "my_private_tool", "resource": "*", "effect": "allow" }],
            "instructions": ["~/.config/opencode/instructions/sherlock-personal.md"]
          }
        }
      }
    }
  ]
}
```

Do not put permission rules in native `agents.<id>.permissions` for these agents: OpenCode merges
global JSON rules *before* a Markdown agent's own frontmatter rules, so the agent's catch-all
`* * deny` overrides them. The plugin appends `agents.<id>.permissions` after every other rule
(re-applied whenever agents reload), so they are the last match and win. Any agent ID works,
not only the bundled ones. A native `system` override replaces the prompt. Bundled helpers
receive no automatic review-tool grants; explicit private tool rules on other agents are also
preserved. Existing skills with the same ID take precedence over bundled skills.

The public skill set is the seven review skills (`code-beaver-context`, `code-beaver-detailed`,
`code-beaver-diff`, `code-beaver-export-findings`, `code-beaver-findings`, `code-beaver-report`,
`code-beaver-review`), the distinct `code-beaver-explain` finding workflow, `stormy-brainstorm`,
`orca-cli`, `common-ask-tui` and `permission-denied-fallback`. Standalone `explain`,
visual-explainer, Plannotator, document/prototype skills, Diffity and other personal workflows
remain separately installed. Grant access to personal skills in the plugin's `agents.Sherlock.permissions` option.

## Private instruction files

Extend the public prompt using the plugin's `agents.<id>.instructions` option (shown above)
instead of copying it into native `agents.Sherlock.system`. The older `agentInstructions` map
(`{ "Sherlock": ["…"] }`) still works; files from both are appended in that order.

Only explicitly configured files are read. `~/` expands to the user's home; relative paths resolve
from the invocation directory. Files load when the plugin starts; restart after editing them.
Their text is appended to the selected agent's system context on each model request, including
after compaction; it does not replace the public prompt or grant tools. Keep banners, presentation
preferences and optional private helper policies in these private files. Models stay in native
JSON; permission rules go in the plugin's `agents` option. Keep private files out of the public package.

Native finding Explain always works through the plugin server: it validates the same spec shape
as the daemon, reads real source, writes `.code-beaver/explainers/`, and saves the explainer on
the finding. With the daemon connected, Orca reads that same finding record. It does not need
Plannotator. Plan dispatch likewise has no viewer dependency: it sends selected findings and
their chosen recommended fixes or verbatim steering to the configured planning agent through
a hidden, one-shot context packet. Only a short dispatch acknowledgement appears in chat.
The agent is asked to create an implementation plan using its normal workflow; its private
instructions own any later approval steps. No provider setting or packet-reading tool is required.

## Orca companion mode

When opencode runs inside Orca **and** Orca has the Code Beaver plugin enabled, this plugin also
runs the reviews people start from Orca's panel: in a new session with `Sherlock`
(or the agent and model chosen in Orca), or in an existing session picked there. It reports its
sessions to Orca, which can open them. The mode follows Orca's plugin being enabled or disabled,
workspaces opening and closing and daemon restarts, without polling; a review already running
always finishes. See `docs/plans/opencode-companion-reviews.md` §3.4.

## Development

```sh
bun run test          # every suite (the daemon ones need target/debug/code-beaver)
bun run typecheck
```

Origin: this plugin was developed in a private opencode configuration and moved here unchanged
except for the daemon-backed storage, the companion, the bundled reviewer and test fixtures
that depended on that configuration.
