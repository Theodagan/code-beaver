# Functional testing

Everything below runs against the real daemon, Orca and opencode. Nothing touches your own
opencode setup: the opencode side runs in a sandbox (`.sandbox/opencode`, private server) or in
Docker. Before you start: `scripts/check.sh` is green, and the Orca plugin is installed from
`packages/orca` (`orca plugin update local.code-beaver` after changes).

## Setups

| Setup | Command | Shares the daemon with Orca | For |
|---|---|---|---|
| **Sandbox** (recommended) | `scripts/opencode-sandbox.sh --host-auth` | yes | the opencode plugin, and Orca ↔ opencode (companion) |
| Docker | `scripts/opencode-docker.sh --host-auth` | no (its own daemon) | the opencode plugin alone, fully isolated |

- Without a project argument both open a demo checkout with uncommitted bugs (`src/cart.ts`)
  and a **mocked, already published review** of them (5 findings, testing advice), so the UI can
  be explored with no reviewer run (`docker/opencode/seed-review.sh`, report in
  `docker/opencode/demo-review/report.json`; it goes through the daemon's real publish path and
  skips seeding when the checkout already has findings). Give a path to use your own project.
- `--host-auth` copies your opencode logins once; run without it afterwards.
- Docker checks the current source on every launch and reuses unchanged build layers. Restart
  the Docker test after a plugin edit to load it; a running container keeps its original image.
- Trace: prefix with `CODE_BEAVER_DEBUG_LOG=/tmp/cb.log` to log the plugin's daemon and
  companion state.
- Reset the sandbox: `scripts/opencode-sandbox.sh --fresh`. Reset Code Beaver data for a
  checkout: Orca → Settings → Reset.

## 1. opencode plugin alone (sandbox or Docker)

1. Start it, open the Code Beaver sidebar.
2. **Review**: ask "review the uncommitted changes" (or press Review in the sidebar), choose
   `Sherlock`. Expect a published digest with finding IDs, findings in the sidebar.
3. **Finding detail**: open a finding; Previous/Next, Copy, Check, Dispatch, Ignore/Restore,
   Defer (writes `docs/issues/…`).
4. **Explain**: press Explain. The agent investigates and calls `code_beaver_explain_publish`.
   Expect `.code-beaver/explainers/<ID>.html` and `.excalidraw` in the checkout; open the page in a
   browser: call path with the real code (failing line marked), flowchart, fix.
5. **Testing advice (issue #11)**: in the report view, items with a command or prompt show ▸;
   press the ↗ next to one, then "Dispatch all". Expect the checks sent to the conversation.
6. **Dispatch**: send a finding to Build; when the agent finishes it resolves the finding.

## 2. Orca plugin alone

In Orca, open the Code Beaver panel on any workspace (the sandbox demo works too: open
`.sandbox/demo` as a folder workspace, or use a real project).

1. Header: beaver, branch, severity bar and badges; refresh/settings icons.
2. Review sections: title with open count, severity bar, icon row (select, open, rename,
   export, resolve all, dissolve — the destructive ones ask "Confirm …" in place).
3. Finding: severity-bordered card, toolbar (Dispatch fix, open file, resolve, check, explain,
   more), tabs Overview / Explain / Steering / History.
4. Review detail → Testing advice: ▶ runs a command in a new terminal; agent icon or
   "Dispatch all" sends checks to an agent.
5. Settings → Explainers: choose page / board / Markdown.
6. Status bar `N open`; palette commands `Code Beaver: …`.

## 3. Orca ↔ opencode (companion mode)

1. In an **Orca terminal**, inside the workspace to review:
   `scripts/opencode-sandbox.sh --host-auth "$PWD"` (from the repository, or give its full path).
2. In Orca's panel → **+ Review**: the "Who" step lists `opencode · Sherlock`, a
   model field and "Run in" (new session or an existing opencode session; busy ones disabled).
3. Start review. Running shows "Waiting for opencode", then the reviewer with an open-session
   icon. The review runs in opencode; findings appear in both Orca and the opencode sidebar.
4. Explain from Orca: the Explain tab fills when the agent publishes.
5. Lifecycle: quit opencode → Orca's New review says no reviewer is available. Disable the Orca
   plugin → the sandbox leaves companion mode after ~10 s (debug log); re-enable → it comes back.

## Known limits

- Orca can't open its panel from a command; commands move an open panel.
- Docker cannot be Orca's companion (separate daemon); use the sandbox for section 3.
- The old plugin in `~/.config/opencode` is untouched and still separate.
