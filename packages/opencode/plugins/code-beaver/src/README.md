# Code Beaver source boundaries

Module-first and hexagonal, on the shared kernel (`plugins/shared/kernel/README.md`). The guard
(`npm run test:kernel`) enforces these rules against the graph declared in `../architecture.mjs`.

- `../contract/code-beaver.mjs` — the public RPC contract (`codeBeaverV2Rpc`, id `code-beaver-v2`, plus kernel
  `describe`). The only surface other plugins, and this plugin's own UI, may import.
- `contracts/` — plugin-internal types shared by modules, hosts and the UI.
- `modules/<m>/` — one capability per folder: `domain/` (pure rules), `application/` (services that receive port
  interfaces, never infrastructure or `Plugin.Context`), `ports/` (driven port interfaces), `adapters/driven/`
  (`*.adapter.ts` implementations over host APIs, Git, storage and `lib/`), and `api.ts`, the only file other modules import.

  | Module          | Owns                                                          | Driven ports                                                   | Depends on                       |
  | --------------- | ------------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------- |
  | `findings`      | checkout state, finding rules, directives, defer, writer lock | `ReviewStore`, `CheckoutResolver`, `DeferredIssueWriter`       | —                                |
  | `reviews`       | in-chat review requests, capture, publication, refs           | `SourceCapture`, `ChatSession`, `AgentDirectory`, `RefCatalog` | findings                         |
  | `dispatch`      | agent roles, interactive handoffs, finding tasks, status      | `TaskRunner`, `ModelCatalog`, `OrcaTasks`, `AgentDirectory` | findings, reviews                |
  | `presentations` | Native explainers and report exports                     | `ExplainerFiles`, `OwnedArtifacts`, `ReportExporter`     | findings, reviews                |
  | `patches`       | exact patch preview/apply/recovery                            | `PatchApplier`                                                 | findings                         |
  | `maintenance`   | retention sweeps, purge, legacy inventory/reset               | `LegacyStorage` (+ presentations' `OwnedArtifacts`)            | findings, reviews, presentations |

- `adapters/driven/git/` — shared driven technology (Git runner, relative-path safety); implements no port.
- `main/` — composition root: `services.ts` wires each service to its production adapters, `server.ts` composes one
  instance around a shared `ReviewStore`. Only hosts (and tests) import it.
- `hosts/opencode/` — the only place for `@opencode`/`@opentui` besides `ui/` and `main/`: `server.ts` (plugin entry,
  commands, events), `rpc-handlers.ts`, `register-tools.ts`, `json-rpc.ts`, `tui.tsx`. Review and interactive planning run in the user's chat; finding tasks use plugin-owned child sessions through `TaskRunner`.
- Legacy plugin-root helpers stay allowlisted per layer: `report.mjs` (pure, reviews application), `guides.mjs` and
  `dependencies.mjs` (driven adapters; `dependencies.mjs` also hosts), `schema.mjs` (hosts).
- `ui/` is outside the module rules but reaches the server only through `../contract/` (types from `contracts/`).
- `ui/` uses the approved title-first chat and compact persistent sidebar design:
  - `app.tsx` — one controller behind the sidebar and the panel (state, RPC calls, dialogs, chat anchors);
  - `sidebar/` — up to three clickable named review views with live open-membership graphs and relative ages; selects older reviews, All or Misc. The common-pool header count is independent of view selection. No Audit card, persistent findings list or dispatch section is added. Embedded workspace retains Summary, Quick dispatch, checkbox rows and grouping;
  - `panel/` — finding detail with the Recommended / My steering choice (§5), the dispatch sheet (§6), the report view;
  - `dialogs/` — base picker over `git.refs` (§3), Ignore / Document for later (§7); `settings/` — Settings (§8);
  - `chat/anchors.ts` — `code-beaver-finding` blocks rendered as chat strips with explicit Details/Context/Discuss/Explain actions; no implicit native finding-to-chat navigation;
  - `shared/` — the kit bridge (`kit.ts`), the §0.2 primitives (`Controls.tsx`), `<select>` overlays with a
    `dialog.select` fallback (`menu.tsx`), `syntax-style.ts` (the `SyntaxStyle` `<markdown>`/`<code>` require),
    `BeaverStatus` and the pixel beaver (`beaver/`).

The legacy `.mjs` runtime (`index.mjs`, `tui.mjs` and their modules) has been retired.

## Current delivery status

The replacement is **activated for an explicitly approved live preview** via plugin-root re-export shims
(`server.ts` → `src/hosts/opencode/server.ts`, `tui.tsx` → `src/hosts/opencode/tui.tsx`). Evidence: OpenCode resolved directory plugin entries by file
convention (`dir/server`, `dir/tui`, then the directory), so the previous `exports` switch was inert — `index.mjs` and
`tui.mjs` kept winning and the legacy sidebar stayed visible. The legacy runtime is now deleted, so the shims are the
only entrypoints; `./server-v2` and `./tui-v2` remain aliases. Import/render/fixture tests pass, but actual live host
mounting and the four hands-on gates have not been accepted. No stored history was reset.

## Native review surfaces

- The sidebar's header is the only Code Beaver title (`▾/▸ Code Beaver`, keyboard-focusable) with `•••` (Explain
  review ↗ · Export report… · Restore ignored (n) · Settings…). Expansion is client-local.
- Review cards count current open IDs from each retained non-dissolved publication; the global title graph always counts the whole pool. Reviews with no open findings dissolve automatically, including clean and existing reviews. Dissolution hides the review view without deleting findings or evidence; reopening a finding does not restore a dissolved view. Selection is client-local and never changes membership or historical evidence. `contracts/review-policy.ts` owns pure duration/visibility rules; `ui/state/review-views.ts` derives All/Misc/review membership. Review management uses guarded RPCs. Names and dissolution metadata do not change finding identity. Workspace rows keep existing triage/progress indicators.
- Settings default to 30-day finding/evidence retention and 15-day review dissolution. Publications stamp trusted absolute deadlines; settings changes do not recalculate existing records. Migration adds only missing captured-review dissolution deadlines (creation + 15 days), not new expiry dates. The existing read/sweep pruning persists due dissolution while retaining its review record for occurrence-linked findings. Ordinary evidence expiry still prunes occurrences; operational-record retention remains unchanged. Older code does not understand every new policy: no data-reset rollback.
- `state/sidebar-model.ts` derives current open/empty/loading/running/failure presentation. Zero open findings clears default panel sections and shows `BeaverStatus`; retained sidebar preview cards remain with clean counts. Retained reports and resolved findings require explicit inspection. `app.tsx` binds inspection to session/checkout/branch/reset epoch; switching that identity clears stale inspection and local panel sections, not historical data. Unselected detail falls back to the first current open finding after hydration; navigation uses that same effective finding.
- Background snapshot reads preserve the chosen summary and disclosure state, including delayed first hydration. Equality-stable scope identities invalidate historical inspection and old dispatch context only when session/checkout/branch/reset changes; genuine empty/loading/failure states remain authoritative.
- `shared/Toolbar.tsx` keeps stable keyed three-row buttons on one horizontal row. Finding details fix Previous/Next/Check/Context/Explain/Discuss/History above and Dispatch/Defer/Ignore-or-Restore/optional Apply below a scrolling body. `state/toolbar-layout.ts` budgets Unicode terminal cells, borders, padding and gaps, exhausting short labels before secondary icon-only modes. Focus reveals full action names; icon-only captions have symmetric padding and no empty-label separator. Window controls remain separate from finding actions. The verdict card has no redundant Findings button.
- Launcher: scope radios, base (`Change ▸` → base picker, saved through `settings.update`), reviewer, an optional
  FOCUS passed to `review.start` as `instructions`, and the `review.preview` files line. Reviews run in this chat.
- Quick dispatch: `N selected · M steered`, interactive│task modes with resolved agent names (default from Settings, stored client-side in
  `ctx.storage`, last choice remembered), `Review in panel ▸` and `Dispatch ▸` (`dispatch.send`, no extra dialog).
- Panel: typing steering selects My steering and autosaves through the verbatim directive store (drafts and
  conflict guards unchanged); Recommended keeps the text unused (`finding.fixChoice`). `j`/`k` step, space selects.
- Chat anchors: `ctx.markdown.registerCodeBlockRenderer("code-beaver-finding")` preserves explicit chat-to-panel Details and Context/Discuss/Explain actions. Native Previous/Next and finding selection operate locally, regardless of whether chat anchors are mounted.
- The pixel beaver appears in the launcher, running and clean states and for ~2 s after Dispatch ("Sent N to …");
  Settings → Pixel beaver / Animation still control it. Restore, Ignore, Document for later, Explain and patch
  preview/apply are kept.

Implemented workflows:

- Checkout-plus-full-branch-ref storage (detached commit fallback), conservative identity, recurrence, original advice versus verbatim steering, and explicit reported-versus-reviewer-checked resolution. Requests/cancellation remain session-owned. See the root README for compatibility and optional-capability fallbacks.
- Severity-filterable multiselection inbox and shared native panel, bounded scrolling, reactive theme actions,
  autosaved drafts, checkout-continuous selection, and stale-response/conflicting-draft guards.
  Failed/conflicting draft text is retained by checkout and finding for the mounted workspace, with explicit retry,
  discard and version-checked conflict resolution. Session navigation cannot discard it; its original source deadline
  is not renewed. Unresolved drafts block dispatch/documentation. Unsaved recovery is not persisted across process restart
  or disposal of the TUI plugin; successfully saved directives remain in checkout storage.
- Pre-analysis all-vs-base, uncommitted, committed-vs-base, commit/range capture and literal file selection. Preview fingerprints
  are rechecked at admission. Ambiguous bases ask for Settings rather than inventing main. Reviews run in the user's own
  session (switchAgent to the reviewer + one queued prompt with the request ID and snapshot), as the legacy runtime did.
  Cancellation marks the request cancelled so a late publication is refused; it never interrupts the conversation.
- Every review publishes captured evidence. Capture without `requestID` reserves for the calling session; publication requires its request ID and exact fingerprint. Unsupported categories and missing capture are rejected, with no standalone finding-publication tool. Only Sherlock's definition owns request routing. Default rendering is a compact anchored digest; detailed/full export rendering is separate. Root-cause groups are validated chat data only; optional consequence risks survive storage and full exports.
- Storage compatibility is bounded by `findings/domain/checkout-state.ts`: retired audit payloads remain internally for occurrence-linked expiry, while `capturedReviews`/`reviewState` project captured records for public state, report/export access and source-bound actions. Existing common-pool findings remain usable without a retained captured report. Nothing fabricates provenance, relabels old records or resets retained data.
- Exact structured text patches: file/hunk preview, original-byte hashes, containment/symlink checks, precise hunk positions,
  whole-patch Git preflight/application without staging, writer leases, stale rejection, and hash-based crash recovery.
- `fixChoice` (`recommended` | `steering`) per finding; the verbatim directive store is the steering text. Saving new
  steering selects it, clearing it falls back to recommended, `finding.fixChoice` sets it explicitly (version-guarded).
- `dispatch.sendPlan` uses the resolved plan role for an interactive handoff; `dispatch.send` starts one child task per finding. Pure `buildDispatchPacket` / `renderTfdPackets` preserve the exact task scope, finding identity, steering and observable completion check. Version/epoch/open/steering guards and action-ID idempotency remain. Unconfirmed handoffs stay `uncertain` and are never resent. `dispatch.status` reads only plugin-owned task state; no external run-file polling or projection reader remains.
- Deferred documents through the shared deferred-issue safe-write boundary, persisted links, and replay receipts.
- Finding Explain asks the agent for a visual explainer, rendered by the plugin server (optional daemon-shared storage; no external viewer). Former browser requests retain source fingerprints and versions;
  actual feedback is reconciled through a guarded tool, never interpreted as authorization to dispatch.
- New publication snapshots keep their own finding evidence and severity counts even when reviews publish out of capture order;
  stable IDs connect them to current findings without copying current directives or another review's patch. Snapshot state/history
  describes that report's initial occurrence, not the finding's current triage state. Existing saved snapshots are not repaired from
  mutable aggregates: previously stored mixed evidence cannot be reconstructed reliably.
- `code_beaver_browser_status` acknowledges actual viewer readiness, confirmed startup failure, or an uncertain outcome in the
  originating session. Ready requires a viewer identity from the real tool/CLI launch result, not a queued prompt. It means the
  viewer was prepared, not that a human opened a tab. Duplicate acknowledgements are idempotent; conflicting, expired, and
  post-answer/release updates are rejected. No acknowledgement extends expiry, relaunches, dispatches, or changes finding state.
- Settings-only reviewer/base changes, dependency diagnosis, deadline-aware retention sweeps, marked temporary-artifact cleanup,
  purge blocking around active writers, legacy-writer inspection/stop, and separately confirmed inventory-bound clean reset.

Earlier redesign verification on 2026-10-24 (before phase C): `npm run test:v2` passes **98 tests across 23 files**; `npm run typecheck` and
`npm run format:check` pass. Coverage includes the real TUI setup/slot wiring under a mocked host at 30/39/80 columns
in light/dark palettes, panel fixtures at 45/120 columns, short-host scrolling to neighboring sections, explicit target/scope
routing, keyboard/pointer controls, settings compatibility, publication-local evidence, draft continuity and animation cleanup.
The plugin-local SDK remains pinned to 2.1.0; dependency versions and activation shims were not changed by this redesign.

The wider repository suites were **not rerun for the redesign**. Earlier verification recorded unrelated failures in
agent policy text and legacy UI label assertions; those are historical results, not current claims.
Those files were not changed for this work. Publication still preserves report-compatible string locations.

Import checks and rendered fixtures are not actual live host mounting, browser round-trip or user acceptance.
After loading the changed plugin, check the real sidebar beside Brief Me/Omnara, narrow/wide layout, disclosure and focus,
draft continuity, persisted display switches and active/static mascot behavior. These live redesign checks remain pending,
as do the original hands-on acceptance gates and final legacy retirement.
No clean reset has been executed.

Retention/purge covers Code Beaver-owned storage, not OpenCode conversation/tool history, exported documents, or
independently retained Plannotator history. Expiry prunes on reads/mutations and at scheduled deadlines while the service runs;
expired data is pruned on restart after downtime. Cleanup failures are exposed in Settings and retried, not silently reported as
successful deletion. Active fix/patch leases can outlive expired evidence; late results cannot restore it.

## Earlier sidebar/detail refinement verification (2026-10-29)

Historical results before the four-finding corrections and captured-review-only reconciliation below.

- The findings suites and typecheck pass; focused coverage includes delayed new-session hydration, real scope polling beyond five seconds, independent review/audit membership, relative-age clock cleanup, missing-card geometry, and fixed detail rows.
- Installed OpenCode v2.1.4 passes the read-only smoke test in `--standalone` mode: sidebar mounted/expanded, observed beyond the scope poll, panel mounted/closed, no fresh plugin-operation errors. This opens an existing session; actual new-session acceptance is still not established by that smoke test.
- The shared-host attempt is blocked by `RPC is unavailable: code-beaver-v2`; its log reports an obsolete `eligibleAgent` import absent from current source. The shared service was not restarted and no evidence was reset.
- Repository architecture checks currently fail on unrelated `plugins/local-tools` classification and a `deferred-issue-tool.mjs` host import allowlist. Formatting checks still report pre-existing files outside this refinement (including the earlier publication fixture in `tui-integration-v2.test.tsx`); those unrelated changes were preserved.

## Four-finding correction verification

- Integrated CB-0006–CB-0009 with the user's superseding captured-review-only decision: the Audit card is removed entirely, not restored as metadata-only. The other work's storage/publication changes are preserved.
- `npm run test:findings` passes 11 Node fixtures and 278 Bun tests, with one skipped. This includes the plugin's complete V2 suite. Typecheck and all 16 kernel/architecture tests pass.
- Focused regressions cover delayed initial summary selection, equal/higher-revision refreshes, real event/poll disclosure stability, obsolete dispatch-context invalidation, native navigation with absent/mounted chat anchors, and the confirmed fixed utility/workflow strips including Apply and Restore.
- Installed OpenCode v2.1.4 standalone smoke passes with open findings observed: sidebar mounted/expanded, Summary remained selected beyond a real five-second poll, panel mounted/closed, and zero fresh plugin-operation errors. It opens an existing session; full manual narrow/theme and actual new-session acceptance remain separate from fixture coverage.
- Scoped UI formatting and diff whitespace checks pass. The broad formatting check still flags nine existing/concurrent files outside the formatted UI correction set; no unrelated formatting or shared-service restart was performed.
- CB-0006–CB-0009 were explicitly marked implementer-reported resolved after integration, not reviewer-verified. CB-0004–CB-0005 were not changed.

## Selectable review views verification (2026-11-02)

- Review views, names, manual/automatic dissolution and future-only duration settings are implemented over the existing store. Publication evidence remains separate from current finding state. Dissolving never removes occurrences or changes finding payloads.
- Typecheck, plugin formatting and all 16 kernel/architecture checks pass. Focused fixtures cover overlap/Misc, keyboard and pointer card selection, older-review report/check targeting, selected-view refresh stability, hidden dispatch prevention, preserved drafts, duration validation/persistence and migration/retention boundaries.
- Installed OpenCode v2.1.4 standalone smoke passes: sidebar and panel mount, hydration survives the scope poll, and no new Code Beaver plugin errors occur. This run observed **no open findings**; populated live card interaction, selected-review actions and live Settings acceptance remain manual checks, not claims inferred from fixtures.
- Six existing `panel-v2.test.tsx` failures (three outdated expand/reduce glyph assertions and three missing-control layout assertions) were reproduced against an isolated clean HEAD copy with the same installed dependencies. They were not repaired or hidden in this feature. Repository-wide whitespace checks also flag unrelated Omnara work; scoped Code Beaver whitespace checks pass.
- Final `npm run test:findings`: 11 Node tests pass; Bun reports 316 pass, 1 skipped and those same 6 baseline failures across 48 files. No new failing test remains.
- No clean reset, shared-service restart, review/fix model launch, commit or upload was performed. The exact native-approved plan is preserved under `docs/plans/review-views-k7m2/` with its source hash.

## Explicit boundaries and activation

- Direct patches support existing UTF-8 LF text files with terminal newlines. Binary, CRLF, no-newline, symlink/submodule,
  rename, mode-change, create, and delete operations are rejected; use a confirmed implementation agent for those changes.
- The lease serializes plugin-owned writers only. External editors and independent agents are not excluded.
- RPC admission pins one scope throughout the operation; reset expectations are checked under the storage lock. An expiry-only store operation serves inactive branch maintenance without relaxing user-write guards. Sweeps enumerate validated owned branch namespaces, not only the startup branch.
- History identity includes current Git/index/file metadata and a 15-second cache lifetime; Refresh history reissues retrieval without a new review. Captured commit provenance remains distinct from current-source history.
- Chat cards show severity/title, absolute-file metadata and explicit Details/Context/Discuss/Explain actions. Panel/workspace action/navigation buttons have icons and three-row targets. Live Orca file-menu recognition is not established by fixtures alone.
- Full browser review is a **captured** static patch, not a live worktree browser. It intentionally disables live staging/base switching.
  Finding guides contain retained review evidence and separately labelled current custom steering.
- Plan dispatch delivers a hidden findings/fixes packet to the configured planning agent. Planning and any later approval belong to that agent's normal workflow. Standalone `/explain` is independent; Code Beaver does not select a plan review provider.
- Both server/TUI preview entries switch together (plugin-root `server.ts`/`tui.tsx` shims; `exports` is inert for
  directory plugin targets). Do not enable both implementations together.
- Retiring the legacy runtime must preserve or relocate the shared `schema.mjs`, `report.mjs`, `dependencies.mjs`
  and `guides.mjs` helpers and their transitive imports: replacement source still uses them. Do not delete every root `.mjs` file.
  Activation must switch both exports together, complete live acceptance, and separately confirm the enumerated reset after all writers settle.
  Code rollback (from git history) cannot recover deleted review history.
