# Code Beaver for opencode in this repo, and reviews from Orca through it

Status: implemented 2026-12-02 (first cut, §12); owner decisions in §10, §11 settled with the
recommendations (legacy views read-only; notifications from Orca only). Builds on `orca-ui-redesign.md`
(implemented). Nothing here touches `~/.config/opencode`. The new plugin lives in this repo, and
the owner installs it in place of the old one.

## 1. Goal

1. **A new opencode plugin, `packages/opencode`, that reproduces today's Code Beaver opencode
   plugin 1:1:** the same tools, skills, sidebar, panel, chat cards, settings, dispatch and pixel
   beaver. It is independent (it runs with or without Orca) and daemon-backed: its findings live
   in the Code Beaver daemon, so opencode and Orca share one pool per checkout and branch.
2. **Companion mode.** The plugin also serves Orca, but only when both of these hold:
   - it runs inside Orca;
   - Orca has the Code Beaver plugin enabled.

   In that mode it runs the reviews started from Orca, either in a new opencode session with the
   bundled Sherlock reviewer, or in an opencode session that already exists, as the person
   chooses.
3. **Orca stops launching reviewers itself.** Reviews go only through companions. Fixes, checks,
   plans and Explain keep Orca's `agent.launch` for now; they move to companions in a later phase.

## 2. Architecture

```
                         code-beaver daemon (Rust, one per user)
          findings · reviews · captures · dispatch records · host registry (in memory)
               ▲                    ▲                                  ▲
     JSON-RPC  │                    │ host.register {orca, workspaces} │ host.register {opencode, …}
               │                    │                                  │ review.queued → claim
   code-beaver CLI          Orca plugin (worker + panel)      opencode plugin (packages/opencode)
   (any agent)              starts reviews, shows, opens       server: tools, RPC, agents, skills
                                                               TUI: sidebar, panel, chat cards
```

- **The daemon** is the only store and the only owner of the domain rules. It gains the methods
  the old plugin needs (§4) and a registry of the hosts currently connected.
- **The opencode plugin** is a thin client. It keeps the old plugin's *contract* (RPC method
  names and shapes, tool names and schemas, skill names) so the ported UI and agents work
  unchanged, and replaces its storage and services with daemon calls.
- **Orca** queues reviews for a companion and shows their progress. It never launches a reviewer.

## 3. The opencode plugin (`packages/opencode`)

### 3.1 What "1:1" covers

Inventoried from `~/.config/opencode/plugins/code-beaver` (about 17,600 lines) and the global
context it relies on. Each line is a parity item with a test (§8).

| Surface | Items |
|---|---|
| Tools | `code_beaver_review_capture`, `code_beaver_review_source`, `code_beaver_review_publish`, `code_beaver_findings_get`, `code_beaver_resolve`, `code_beaver_browser_status`, `code_beaver_browser_feedback`, `deferred_issue_write`, `dispatch` (read-only Orca worker progress) — same names, schemas, outputs and permission grants (`toolGrantExclude`) |
| RPC (TUI ↔ server) | `state.get`, `settings.get/update`, `git.refs`, `review.preview/start/cancel/rename/dissolve/resolveAndDissolve`, `finding.resolve/directive/disposition/fixChoice/defer/history/check`, `patch.preview/apply/recover`, `report.export`, `dispatch.send/sendPlan/cancel/status/model/models`, `browser.start/release`, `dependencies.check`, `maintenance.inspect/reset`, `data.purge`, `legacy.get` |
| TUI | Sidebar (title graph, action row, up to three review cards, Resolved findings link, quick dispatch, launcher card); panel (review summary, report view, finding detail with Previous/Next/Resolve/Check/Copy/Explain above and Dispatch/Defer/Ignore/Apply below, dispatch sheet); dialogs (base picker, reason); Settings (roles, retention, display, maintenance); chat review cards and finding anchors (Details / Set as context / Discuss / Explain); commands; pixel beaver (image, blocks, glyph tiers) |
| Agents and roles | Reviewer, plan, task and Fix Now roles discovered dynamically with the same fallbacks; interactive plan dispatch (one-turn context splice), task dispatch (one child session per finding), Check sent to the current conversation |
| Presentations | Plannotator guides from the captured diff (`guides.mjs`, `dependencies.mjs`), Explain, export |
| Global context | Skills `code-beaver-review`, `-report`, `-detailed`, `-diff`, `-context`, `-findings`, `-export-findings`, `code-beaver-explain`; instruction `code-beaver-resolution.md`; **bundled reviewer agent `Sherlock`** |
| Plugin options | `findingRetentionDays`, `toolGrantExclude` |
| Data | The old plugin's stored checkouts (same `code-beaver.checkout/v2` documents) imported once into the daemon (§4) |

### 3.2 How it is built

- **Layout.** Port the old source tree as it is (`src/ui`, `src/hosts/opencode`, `contract/`,
  `report.mjs`, `guides.mjs`, `dependencies.mjs`, the beaver assets). Then replace
  `src/modules/*` and `src/main/services.ts` with a single **daemon facade** that implements the
  same service interfaces by calling the daemon. The old code is already split into ports and
  adapters, so the UI, the RPC handlers and the tool registration change only at their imports.
- **Stays in the plugin** (it needs the host): session creation and splicing context into a
  session, the agent registry and permissions, chat rendering, Plannotator guide export,
  clipboard, and the TUI.
- **Moves to the daemon:** state, capture, report validation, rendering, findings, dispatch
  records, patches, maintenance and retention.
- **Daemon connection.** It finds the `code-beaver` binary the same way the Orca worker does
  (bundled `bin/`, the plugin option `daemonPath`, `PATH`). Then `subscribe`, reconnect on drop,
  and re-render on `state.changed`.
- **Bundled reviewer `Sherlock`.** It is derived from `Sherlock.md` and reduced to
  review. Its permissions:
  - allow read, grep, glob and the read-only git commands;
  - allow the `code_beaver_*` tools and the `code-beaver-*` / `code-beaver-explain` skills;
  - allow edits only under `.code-beaver/`;
  - deny every other shell command. There are no "ask" rules, so unattended sessions never
    block.

  The id is distinct, so it never collides with the owner's own `Sherlock`.
- **Skills and instruction** are bundled under `packages/opencode/skills/` and
  `instructions/`. They are registered by the plugin where the API allows (`ctx.skill`,
  `ctx.reference`). Anything it cannot register is a documented one-time install step for the
  owner (§9).
- **Toolchain:** TypeScript and Solid/OpenTUI like the old plugin. Tests run with `bun test` as
  the old `test:v2` does; `scripts/check-opencode.sh` runs them, typechecks, and is added to
  `scripts/check.sh`.

### 3.3 Companion mode

Companion mode is decided per checkout. Both conditions must hold:

1. **In Orca:** the opencode process has Orca's environment (`ORCA_APP_VERSION` and the others),
   or the checkout's directory is one of the workspaces the Orca worker registered (this covers
   an opencode background service not started from Orca).
2. **Orca's Code Beaver plugin is enabled:** an Orca host is currently registered with the daemon.
   Orca runs that worker only while the plugin is enabled, and its registration disappears when
   the plugin is disabled or Orca quits.

The daemon answers both through `hosts.list`, and the plugin re-evaluates on `hosts.changed`.

| | Standalone | Companion |
|---|---|---|
| Tools, TUI, skills, dispatch from opencode | yes | yes (identical) |
| Accept reviews queued by Orca | no | yes: claim, then run in a new or chosen session |
| Report its sessions to Orca (for "reuse") | no | yes |
| Desktop notifications | its own, as today | left to Orca, to avoid duplicates |
| Sidebar badge | — | "Orca companion" |

### 3.4 When companion mode is computed: lifecycle

Companion mode is never computed once and cached. It is a value per checkout, recomputed on every
event below, with no polling. Inputs and formula:

```
inOrca(checkout)  = processHasOrcaEnv  ||  checkout ∈ orcaWorkspaces
orcaEnabled       = at least one host "orca" registered with the daemon
companion(checkout) = inOrca(checkout) && orcaEnabled && daemonConnected
```

`processHasOrcaEnv` is fixed for the life of the opencode process. Everything else changes at
runtime.

| Event | Source | Effect |
|---|---|---|
| Plugin setup | opencode | Compute for every checkout it serves; nothing is assumed before the daemon answers. |
| Daemon connected / reconnected | plugin's socket | `host.register`, then `hosts.list`, then recompute. While disconnected, `companion = false` (nothing can be claimed anyway). |
| Daemon restarted | socket drop + reconnect | Same as above. Hosts re-register on reconnect. The daemon's registry is in memory, so it rebuilds from registrations and never holds stale entries. |
| Orca's plugin enabled / Orca starts | Orca worker activates and registers `orca` | `hosts.changed`: recompute; checkouts entering companion mode run `review.pending` to pick up anything queued. |
| Orca's plugin disabled / Orca quits / worker restarts or updates | Orca worker's socket closes | `hosts.changed`: recompute; checkouts leave companion mode (after the grace period below). |
| Orca workspace created, removed or focused elsewhere | Orca worker sends `host.update {workspaces}` (from `workspace.created/removed/changed`) | `hosts.changed`: recompute `inOrca` for the affected checkouts. |
| opencode session opened in a new directory / branch switched | opencode session and VCS events | Recompute for the new checkout id (directory + branch). Findings follow the branch as everywhere else. |
| Plugin disposed (opencode quits) | opencode | The companion's socket closes; Orca's New review sees that no companion serves the checkout. |

**Transitions.**

- **Entering companion mode:**
  - catch up with `review.pending` and claim what is waiting;
  - report this checkout's sessions to Orca;
  - stop showing desktop notifications (Orca shows them);
  - show the sidebar badge.
- **Leaving companion mode:**
  - stop claiming new requests;
  - work already claimed or running continues: its session still publishes through the tools,
    which work in both modes;
  - nothing is cancelled or relaunched automatically;
  - requests still queued stay queued. Orca shows them as "Waiting for opencode" with Cancel,
    and a companion that serves the checkout later claims them;
  - desktop notifications come back to the plugin;
  - the badge is removed.
- **Grace period against flapping.** An Orca worker restart (plugin update, `orca plugin
  restart`) drops its registration for a moment. The plugin delays *leaving* companion mode by
  10 s in its own process; *entering* is immediate. The daemon itself keeps no timers.
- **Single owner per request.** A request belongs to whichever companion claims it, whatever its
  mode afterwards. A companion that leaves and comes back does not claim the same request twice:
  `review.claim` is idempotent for the claimant and refused for anyone else.
- **Visible state.**
  - opencode Settings show the mode per checkout and why: "Companion: Orca 1.4.272, workspace
    registered", or "Standalone: Orca plugin not enabled".
  - Orca's Companions block shows which opencode instances serve which checkouts.
  - Both update live on `hosts.changed`.

**Tests.**
- Unit: the formula over every input combination.
- Plugin: register / unregister, workspace update, daemon restart, grace period (flap under
  10 s leaves the mode unchanged; longer leaves it), and an in-flight review still publishing
  after the mode is left.
- Daemon e2e: `hosts.changed` on register, `host.update` and disconnect; the registry is empty
  after a daemon restart until clients re-register.

## 4. Daemon (`crates/`)

### 4.1 Host registry and review routing

This state lives in memory and per connection: no timers, no polling, 0 idle wakeups.

| Method / event | Purpose |
|---|---|
| `host.register {host: orca\|opencode, version, workspaces?, agents?, models?}` | A client announces itself. Dropped when its socket closes. |
| `host.update {workspaces}` | Orca's worker reports workspace changes without re-registering. |
| `hosts.list {directory?}` / event `hosts.changed` | Who is connected and which workspaces Orca serves. Emitted on register, update and disconnect; each companion computes its mode from it (§3.4). |
| `host.sessions {directory}` (companion → daemon on request) / `review.sessions` (Orca) | The opencode sessions of a checkout: title, agent, busy or idle, last activity. Used for "reuse". |
| `review.start` + `host, agent?, model?, sessionId?` | Queue a review for a companion (`queued`). With `sessionId`, the review goes into that existing session. Refused when no companion serves the checkout. |
| event `review.queued` | Sent only to companions serving that checkout. |
| `review.claim` | Atomic: the first claim wins (`claimed`) and gets the launch prompt; later claimants are refused; a replay by the winner is idempotent. |
| `review.pending {host}` | Catch-up for a companion that connects late. |
| `review.launched` + `sessionId` | `claimed` → `running`. |
| `review.ended` | Unchanged: the session ended without publishing. |

### 4.2 Gaps for 1:1 parity

The old plugin does these things and the daemon does not yet. Each gets a method plus an e2e
check.

- **Captures started by an agent** (`code_beaver_review_capture`): an agent in opencode starts
  its own captured review. `review.start` from a host session, owned by that session.
- **Former session results** (`legacy.get`): read the old per-session stores read-only, adopt
  their reviewer, base and display settings, never import them automatically.
- **Plannotator guides** (`browser.start/release`, `browser_status/feedback` tools): the
  `browserReviews` records the model already keeps.
- **Patch recovery** (`patch.recover`).
- **Plan dispatch and in-session Check:** records only; the context splice stays in the plugin.
- **Model catalog** for dispatch (`dispatch.models`): reported by the opencode host, not the
  daemon.
- **`checkout.import`:** a one-time import of the old plugin's stored documents (same schema)
  into the daemon. It is refused when the daemon already has a document for that checkout, and
  keeps a backup copy of the source. Run by the owner, never automatically.

All of it is checked in `scripts/e2e.sh`, which gets a fake companion (a small Python client on
the socket) for the routing paths: register, queued, claim race, pending, sessions, ended.

## 5. Orca plugin (`packages/orca`)

- **New review, "Who".**
  - Reviewer: `opencode · Sherlock` (from `hosts.list`).
  - Model: "Agent default" plus the companion's models. When none is chosen, the agent's own
    default applies.
  - **Run in:** "New session" (default), or one of this checkout's existing opencode sessions
    (title, agent, idle or busy). A busy session is shown but disabled.
  - With no companion serving the checkout, a Callout says "Open this workspace in opencode with
    the Code Beaver plugin to run reviews" and Start is disabled.
- **What the worker stops doing.** It no longer calls `agent.launch` for reviews, and the
  report-file fallback is removed. The worker registers as host `orca` with the paths of its
  workspaces, and updates them on `workspace.created/removed/changed`.
- **Running rows.**
  - `queued`: "Waiting for opencode", with Cancel.
  - `claimed` or `running`: agent, model, session title and elapsed time.
  - **Open** (on click only): `agent.resume {agent: "opencode", sessionId}` opens a terminal on
    that session.
- **Command.** `Review uncommitted changes now` uses a new session with the default reviewer and
  model.
- **Settings.** Default reviewer and model, and a Companions block (connected hosts, versions,
  the checkouts they serve).
- **Unchanged for now:** fixes, checks, plans and Explain (`agent.launch`).

## 6. Review flows

**New session.**
1. Orca's `review.start` queues the review.
2. The companion gets `review.queued` and claims it.
3. It creates a session in the checkout with agent `Sherlock`, the chosen model and
   the title `Review · <name>`. The prompt tells the agent to load `code-beaver-review` and call
   `code_beaver_review_source` for request R.
4. `review.launched {sessionId}`.
5. Sherlock publishes through `code_beaver_review_publish`. The daemon emits `state.changed`;
   Orca and the opencode sidebar both update.

**Existing session.** The same, except step 3 sends the review prompt into the chosen session
(switching it to `Sherlock` for that turn, as the old plan dispatch switches agents).
A busy session is refused at claim time ("session is busy").

**The session ends without publishing:** the companion calls `review.ended`, the request
becomes failed, and Orca sends one notification.

## 7. Failure cases

| Case | Behaviour |
|---|---|
| No companion for the checkout | Start refused with the reason; New review explains it. |
| Companion connects after the request | Catch-up through `review.pending`. |
| Two opencode instances serve the checkout | Atomic claim: one runs the review. |
| Companion crashes after claiming | The panel shows "opencode stopped before starting the reviewer" once its connection drops; Cancel is offered; no automatic relaunch. |
| Orca's plugin disabled mid-review | The companion leaves companion mode for new requests; a running session continues and still publishes to the daemon. |
| Chosen session became busy | Claim refused with the reason; the request stays queued for a new choice or Cancel. |
| Bad report | The tool returns the daemon's error; the agent corrects it and publishes again. |
| Owner's own `Sherlock` installed | Installer refuses to overwrite it; retain it as `legacy-Sherlock` before installing the public definition. |
| Old and new plugin both installed | Same tool names: refused at setup with a clear message; the owner removes the old entry (§9). |

## 8. Verification

- **Rust:** unit tests for the new domain logic; `scripts/e2e.sh` for every new method and the
  fake-companion routing.
- **opencode plugin:**
  - ported tests from the old `tests/*-v2` suites, running against a test daemon (the old suites
    become the parity checklist);
  - new tests for companion-mode detection, claim and run (new and existing session) and the
    daemon facade.
- **Orca:**
  - worker test with a fake companion: queued → claimed → running → published; `agent.launch` is
    never called for reviews; Open uses `agent.resume`;
  - panel scenarios: no companion, waiting, running with Open, choosing a session, model select.
- **Live smoke, run by the owner:** in Orca, start a review into a new session and into an
  existing session; check that the findings appear in both Orca and the opencode sidebar.
- **Budgets:** the daemon stays under 10 MB of memory with 0 idle wakeups, with hosts connected.

## 9. Delivery order

0. **Spikes** against a private opencode server (`opencode --standalone`), never the owner's
   running service. Results go to `docs/plans/opencode-companion-spikes.md`.
   - Can a plugin register an agent? `AgentEditor` has no `add`. Fallback: ship the agent file
     and an install step that links it into the agents folder.
   - Can a plugin register skills and an instruction (`ctx.skill`, `ctx.reference`)?
   - Session creation with agent, model and directory; sending a prompt into an existing session
     with a one-turn agent switch; reading session busy/idle and end events.
   - Does the background service see `ORCA_*` (decides whether the registered-workspace path is
     the main path)?
   - Does Orca's `agent.resume` open a session the service created?
   - Is `bun` available for the test suite?
1. Daemon: host registry, routing, the gaps in §4.2, `checkout.import`; e2e.
2. opencode plugin, standalone: port the tree, the daemon facade, tools and RPC parity, bundled
   agent, skills and instruction; ported tests green.
3. Companion mode: detection, claim, new and existing session, session listing.
4. Orca: Who/Model/Run in, waiting/running/Open rows, worker registration, removal of the review
   `agent.launch` path and the report-file fallback; tests.
5. Docs and an install guide. **Owner steps:** remove the old `./plugins/code-beaver` entry from
   `opencode.json`, add the new package, run `checkout.import` once, reinstall the Orca plugin,
   run the live smoke tests, review visuals.

## 10. Decisions (owner, 2026-12-01)

1. Reviews from Orca go only through companion plugins, with the choice of a **new session or an
   existing opencode session** of the checkout.
2. Fixes, checks, plans and Explain move to companions in a **later phase**.
3. The reviewer is a **bundled copy** derived from `Sherlock.md`: `Sherlock`.
4. The opencode plugin is **reproduced 1:1 in this repo**, chat rendering included, as an
   **independent, daemon-backed** plugin that switches to companion mode only when it runs in
   Orca and Orca has the Code Beaver plugin enabled.
5. "Reuse" means an **existing opencode session** of the checkout.
6. Default review model: **the agent's own default** (the form can override it).
7. Skills and the resolution instruction are **bundled in the plugin**, with documented install
   steps for anything the API cannot register.

## 11. Still open (answer before step 2)

- **Scope of 1:1:** reproduce the retired-audit display and the "former session results"
  adoption too, or only import their data? (Recommended: keep `legacy.get` read-only and drop
  nothing visible.)
- **Desktop notifications in companion mode:** Orca only (recommended), or both?

## 12. Implementation notes (2026-12-02)

- **Copy, then minimal change.** `packages/opencode` is the previous plugin moved as-is with its
  shared dependencies (same relative layout, so no import changed). Its own suites pass here:
  481 tests, plus 8 new. Changed: a clock-shift preload for the TUI suites (their fixtures were
  dated 2026-10-25 and dissolved after 15 days), the architecture test's plugin list, and one
  test that read the private opencode configuration (now `opencode.example.json`).
- **Daemon-backed by storage, not by rewrite.** Deviation from §3.2: instead of replacing the
  plugin's services with daemon calls, its storage adapter keeps the plugin's domain logic 1:1 and
  stores the same `code-beaver.checkout/v2` documents in the daemon (`checkout.document.get/put`,
  compare-and-swap on the revision). A test proves the TypeScript and Rust rules read each
  other's documents without rewriting them. Two rule sets now exist for one document; the shared
  schema and that test guard them, and moving rules into the daemon remains possible later.
- **Reviews from Orca** reuse the plugin's own flow: the daemon arbitrates the claim, the plugin
  starts or picks the session, rebinds the request to it (its tools only accept their own
  session's request) and queues its own reviewer prompt.
- **Not possible through the plugin API:** registering an agent or an instruction. The bundled
  reviewer (`agents/Sherlock.md`) and the instruction are install steps
  (packages/opencode/README.md). Skills are registered by the plugin.
- **Not done yet:** a live run inside opencode (the plugin was exercised by its suites, a real
  daemon and fakes of the opencode session API: `session.create` without a parent and
  `session.active` need the live smoke test); importing the previous plugin's stored findings
  (`checkout.import`, §4.2); the model list from opencode (Orca offers a free-text model field
  until the companion reports models); the remaining §4.2 parity methods, which the plugin
  still implements itself.
