# Code Beaver findings and review workspace

The runtime lives under `src/`; see [`src/README.md`](src/README.md) for architecture, workflows, restrictions and
safeguards. OpenCode resolves directory plugin entries by file convention, so the plugin-root `server.ts` and `tui.tsx`
re-export `src/hosts/opencode/server.ts` and `src/hosts/opencode/tui.tsx`. The legacy `.mjs` runtime has been retired; the root keeps only the shared
helpers the replacement still imports (`schema.mjs`, `report.mjs`, `dependencies.mjs`, `guides.mjs`, and the read-only `orca-workers.mjs` adapter).

Configure the server plugin:

```json
{
  "package": "./plugins/code-beaver",
  "options": {
    "findingRetentionDays": 30,
    "reviewDissolveDays": 15,
    "reviewerId": "",
    "planAgent": "",
    "taskAgent": "",
    "fixNowAgent": "",
    "base": "",
    "display": { "mascot": true, "motion": true },
    "reportLanguage": "english",
    "dispatchModelProviders": [],
    "toolGrantExclude": ["an-agent-without-code-beaver-tools"],
    "daemon": false,
    "daemonPath": ""
  }
}
```

Plugin options from `opencode.json` provide defaults for checkout settings. These can be overridden per-checkout through the Settings panel. Available options:

- `findingRetentionDays`: Default finding retention period in days (default: 30)
- `reviewDissolveDays`: Default auto-dissolve period for review views in days (default: 15)
- `reviewerId`: Default reviewer agent ID (empty string = dynamic fallback)
- `planAgent`: Default plan agent ID (empty string = dynamic fallback)
- `taskAgent`: Default task agent ID (empty string = dynamic fallback)
- `fixNowAgent`: Default Fix Now agent ID (empty string = same as taskAgent)
- `base`: Default base branch for reviews (empty string = repository default)
- `display`: Default display preferences (`mascot`, `motion`)
- `reportLanguage`: Default report language (`english` or `french`)
- `dispatchModelProviders`: Restrict dispatch model picker to these provider IDs (empty = all providers)
- `toolGrantExclude`: List of agent IDs to exclude from tool grant permissions
- `daemon`: Path to daemon binary, or `false` to disable daemon mode
- `daemonPath`: Explicit daemon path override

## Reporting and ownership

- `deferred_issue_write` is a standalone utility rooted at `ctx.location.directory`, with its unchanged create/replace/validate schema, defaults and JSON output. It reuses `lib/deferred-issue-write-io.mjs` for collision-safe creation, atomic replacement and containment/symlink checks. It requires no finding session and does not change internal finding deferral workflows. Fixture/owner surface: `createDeferredIssueTool(directory)` from `src/hosts/opencode/deferred-issue-tool.mjs` builds the tool from one directory argument, and `registerReviewTools(ctx, services)` imports in Bun with stub services for the tool-ownership fixture migration (host fixtures must provide `ctx.location.directory`).
- Code Beaver is **captured-review only**. Establish scope and capture source before analysis, including uncommitted implementation reviews. `code_beaver_review_publish` requires the request ID and exact source fingerprint, even for one finding. Missing capture blocks publication; there is no alternative route. Review requests use the configured, dynamically resolved reviewer and the shared review skill.
- Reviews publish complete evidence to the workspace before findings appear in chat. Chat gets the returned compact digest and stable anchors. Detailed reports and full-evidence exports remain explicit opt-ins; publication never starts viewers, model work or fixes.
- **Retired data:** historical audit records remain internally until their original expiry without relabeling as captured reviews. They are excluded from review selection, report/export access and the sidebar. Their existing findings remain in the common pool with unchanged IDs, dispositions and occurrence-linked retention. There is no audit or standalone debugging-finding publication capability.
- **No unlinked fallback:** use the returned Markdown verbatim. If publication fails or is unavailable, report the blocker, not completed unlinked findings. Tentative hypotheses and informational explanation remain possible. Missing/stale initial scope requires current-scope evidence reinspection before publishing, not refreshing guards and replaying old conclusions. Runtime guards enforce tool-call correctness; publication-first prose is an instruction/test contract, not a universal output interceptor or chat scraper.
- Findings/reviews are shared by **canonical checkout + full branch ref**, not repository-wide. Detached HEAD uses checkout + commit. Branch renames do not transfer records. Operations re-resolve scope; scoped UI writes, checks and captured completions reject branch drift. Requests, interruption/cancellation and chat delivery remain session-owned.
- Settings discover visible agents dynamically. Plan, task, Fix Now and reviewer roles are independently configurable. Unset/stale plan uses built-in `plan`, then a visible read-only primary; task uses built-in `build`, then an editing primary; Fix Now defaults to task; reviewer prefers a read-only primary other than plan, then plan. Tool grants exclude only agents named by `toolGrantExclude` (default: none).
- New branch namespaces start empty. Workspace → Review summary → Former session results/settings exposes retained old session reports read-only for copying/export, and explicit adoption of that session's reviewer/base/display preferences. No automatic import or arbitrary choice among conflicting session settings. Old store bytes are untouched. Rollback does not copy new branch records into former session stores.
- Finding/evidence retention defaults to **30 days**; review views auto-dissolve as soon as they have no open findings, or after **15 days**, whichever comes first. This includes clean and existing reviews. Both durations are editable in Settings and apply only to future publications/occurrences. Each occurrence keeps its absolute evidence deadline: a later shorter policy cannot truncate an earlier still-retained occurrence. Dissolution never deletes findings or renews retention, and a reopened finding does not restore its dissolved review. Purge/reset never deletes independent chat, exported documents or Plannotator history.

## Review views

- The existing reviews are named, overlapping views of the same checkout-and-branch findings pool, not separate stores. Click a sidebar card or use **All reviews / findings** to select a review, **All findings**, or **Misc** (findings with no non-dissolved review membership). The sidebar offers up to three recent available reviews; older ones remain in the selector. Its header always counts the global pool, not the sum of overlapping cards.
- The launcher accepts an optional name alongside its existing focus instructions. Unnamed and chat-initiated reviews receive a unique, memorable 2–3 word name (for example `cheery-ibis`), never derived from scope, base or focus; the name stays stable on replay and can be renamed later. Each published digest opens with a review button that toggles that review's summary in the panel (a second click closes the panel). Summary offers Rename and Dissolve; dissolution removes the proposed view immediately without changing finding IDs, dispositions, steering or evidence. Shared findings stay in other available views.
- Review summaries display the selected publication's historical evidence with current finding statuses. Previous/Next, select-all and dispatch candidates stay within the selected view. Switching views clears bulk selection, not steering drafts. The report icon exports its card's review. Dispatch continues using current findings and newest retained provenance.
- Duration settings are independent. Evidence expiry can remove a view before its auto-dissolution deadline. Dissolved review evidence remains available for existing explicit evidence/provenance routes until ordinary expiry. Operational records and independently aged payloads retain their existing 30-day policies.
- Compatibility: old finding/evidence deadlines are preserved. Existing captured reviews acquire a dissolution deadline 15 days after their original creation, so older cards disappear immediately without losing findings. Retired audits are not promoted. Rollback to older code will not honor dissolution or all configurable-retention assumptions: preserve a backup/export before rollout; do not reset retained data.

## Native surfaces

- **Persistent sidebar:** the title graph counts every current open finding in the common pool, including during loading/running/failure. The action row sits above up to three clickable named review cards, each graphing its own currently open membership. Zero-open cards show an inline `✓`; no Audit card is exposed. All reviews/findings opens the complete view selector. Ages remain compact. No persistent findings list or dispatch section is added.
- **Panel controls:** fixed top navigation/inspection and bottom fix/disposition rows surround scrolling evidence, separate from window controls. Three-row buttons shorten labels before secondary actions become centered icons; focus reveals full labels. No overflow menu or horizontal scrolling is added. Background reads and delayed hydration preserve a chosen summary; real scope changes invalidate stale inspection and pending dispatch context. Unselected detail still falls back to the first open finding.
- **Empty lifecycle:** zero current open findings replaces default panel summary/report sections with the pixel beaver (respecting mascot settings); retained sidebar preview cards remain with clean counts. Loading, running and failure remain distinct. Report and Recently resolved provide explicit retained-evidence access; branch/scope/reset changes clear historical inspection without deleting data.
- **Workspace:** retains the embedded findings list, grouping, multiselection, steering and dispatch, scoped to the selected view. A selected review summary offers Recheck this review, report/Explain/export, rename and dissolution, plus existing resolved/former-result access. When its last open finding closes, the review dissolves and its retained findings remain available in All findings or Misc.
- **Finding detail:** original problem/evidence/advice, optional concrete `Risks if left unfixed`, lazy bounded Git range history, and reported/checked attribution. Relevant Git edits are not proof of defect introduction; uncommitted/unmappable ranges show honest unavailable states.
- **Resolved findings:** The sidebar’s **Resolved findings (N)** link and the report’s **All resolved findings** menu list every retained resolution in this branch, including findings from dissolved reports, regardless of the selected review. Report lists resolved findings separately below the open inbox, newest resolution first. Open a row to read its original context, problem, advice and resolution details, or use Copy / Check. All findings and Misc keep them accessible after their review dissolves, within the configured finding retention period. Resolved rows cannot be selected for dispatch.
- **Resolution:** any working agent (including Sherlock) explicitly calls `code_beaver_resolve` after integrating its own fix; the final integrator reports the finding per finding after reading `code_beaver_findings_get` for scope/epoch/versions, and the finding detail offers the user an agent-independent **Resolve** fallback (reported by the user, not verification). No mandatory notes/tests or automatic review. Scope/version/epoch guards and retry receipts protect each independent batch member. Ignored/deferred dispositions remain user-controlled. Task completion is labelled `done`, not resolved.
- **Check:** the finding-detail action sends the structured finding excerpt and “check if this issue is still in repo” to the current conversation without changing an unsent draft. The current agent investigates; only a verified fix may be reported through `code_beaver_resolve` with fresh scope, epoch and version. Unresolved or uncertain findings stay open. The legacy child-check RPC remains available to existing callers, but the review-level bulk Recheck action is removed. A check has no persisted state, status, digest or cancel action. Historical report evidence is immutable.
- **Chat findings:** severity + bold title, secondary ID/absolute-file-link metadata, then Details / Set as context / Discuss / Explain. Semantic theme colors preserve readable severity labels. Legacy anchors and readable no-renderer output remain supported. Actual OpenCode/Orca file-menu recognition requires live-host acceptance.
- **Actions/navigation:** chat Details explicitly opens the panel; workspace selection stays fullscreen. Whole summary rows open details, excluding compact selection controls. Native finding navigation never jumps to chat or emits a missing-chat notification. Previous / Next / Resolve / Check / Copy / Explain stay above detail; the existing `file:line` link opens source via the terminal host. Dispatch / Defer / Ignore-or-Restore / optional Apply stay below detail. Copy places the structured excerpt on the clipboard without sending. Dispatch opens the interactive/task chooser for that finding without changing bulk selection. Action/navigation buttons are three rows high with icons; short-terminal content scrolls between the rows.
- **Context/discussion:** Chat-card Discuss still hands context to the user; finding-detail Copy is clipboard-only. Removing a selection cannot erase previously sent context; no reinjection after compaction is promised.
- **Correctness:** RPCs pin one branch context and validate reset epochs under the store lock. Retention covers all validated branch namespaces for the canonical checkout, including inactive branches. History caches include live Git/file identity with bounded lifetime and an explicit Refresh history action.
- **Native presentations:** finding Explain is validated and rendered by the plugin server, with optional daemon-shared storage. Standalone operation supports HTML, Excalidraw and Markdown outputs. Plan dispatch is a hidden findings/fixes handoff to the configured planning agent; its own workflow owns plan review and approval. The former global Code launcher is not currently exposed. No Merman adapter is installed/verified: Mermaid retains ordinary fenced-text fallback without duplicate registration or dependency/host upgrades. Prose and citations must stand alone.
- Interactive dispatch switches the user's chat to the resolved plan agent. Task dispatch starts one child session per selected finding with the resolved task agent; Fix Now uses its own configured role. Both preserve the selected fix or verbatim steering. Worker completion never implies finding resolution. Old dispatch records remain readable without rewriting their target or agent.
- The `dispatch` tool delegates to visible subagents; its Orca backend is read-only progress watching through `orca-workers/api.mjs`. Supervised launches and the sole lifecycle consumer belong to `orca-workers`, never this plugin.
- New manual-subagent and primary-background routes are deferred; see [`code-beaver-dispatch-evolution.md`](../../docs/explorations/code-beaver-dispatch-evolution.md).

### Pixel beaver

`src/ui/shared/beaver/beaver.svg` is the prototype's 28×24 SVG, kept as the source of truth. `rasterize.ts` turns it into
RGBA frames (the gnaw step moves the body down and the log right) because OpenTUI's `NativeImage` cannot decode SVG.
`Beaver.tsx` renders the best available tier:

1. **image**: `NativeImage.fromRgba` (nearest-upscaled) in an `<image>`, only when the terminal reports kitty or sixel
   graphics outside a multiplexer. OpenTUI's own block fallback would paint transparent pixels black.
2. **blocks**: truecolor `▀`/`▄` half-block text, 14×6 cells, everywhere else or when the image fails. The 2×
   downsample keeps each block's dominant colour and the facial features (eyes, nose, teeth).
3. **glyph**: monochrome block art for `NO_COLOR` or when the SVG cannot be read.

The Pixel beaver and animation switches live in Settings and persist per checkout.

Run `npm run test:findings` from the repository root.
The focused standalone utility checks run with `node --test plugins/code-beaver/tests/deferred-issue-tool.test.mjs`,
the native guide contract with `node --test plugins/code-beaver/tests/guide-export.test.mjs`.

The opt-in installed-host harness (real `plannotator guide export`, installed `opencode --version`,
config/guidance wiring) runs with `CB_HOST_HARNESS=1 node --test plugins/code-beaver/tests/resolution-check-host.test.mjs`.
It is skipped otherwise: it never restarts the shared service, resolves real findings, or opens a viewer. Effective
agent/tool visibility for Sherlock, Build and the Check child additionally needs one explicitly identified
disposable session on the installed host — the harness records versions but does not claim registry-only access is proven.

The agent can also start a review on its own through the `code-beaver-review` skill (there is no `/code-beaver` command).
