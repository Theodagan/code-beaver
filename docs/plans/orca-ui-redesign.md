# Orca plugin: full UI/UX redesign

Status: approved for implementation, 2026-11-30 (owner decisions in §7). Builds on the extracted
plugin (`packages/orca`, daemon-backed, at feature level with the old one).

## 1. Goal and principles

Code Beaver should feel like a part of Orca, not a web page inside it.

1. **Only Orca's own components** (`orca` catalog: `Stack`, `Row`, `Box`, `List`/`ListItem`,
   `Collapsible`, `Badge`, `Markdown`, `CodeView`, `Toolbar`, `RelativeTime`, `Progress`,
   `Spinner`, `Skeleton`, `Card`, `Tabs` inside details…). No hand-made chrome.
   Rules learned the hard way: `List` may hold only `ListItem`, and `ListItem` must sit directly
   in a `List`; rows with extra controls wrap each `ListItem` in its own one-item `List`.
2. **One scrolling panel** with a clear hierarchy (§2). Detail views open over it with Back and
   Previous/Next.
3. **Narrow first.** Designed at Orca's minimum sidebar width (219 px), then 300 and 420 px.
   Every row wraps or truncates; nothing scrolls sideways.
4. **One primary action per view**, the rest in a toolbar. Destructive actions confirm in place
   (the button turns into "Confirm reset"), never in a modal.
5. **Every state designed**: loading (`Skeleton`), empty, error, daemon missing, no workspace,
   stale write refused (refresh and say why).
6. **No regression**: every action of today's panel stays, plus the additions in §5.

## 2. Hierarchy: reviews own findings

Findings are not a peer of reviews: each finding belongs to a review, or to **Misc**.

- A finding can be reported by several reviews (reviews are overlapping views of one pool).
  It is shown **once**, under its **newest available review**, with "also in <review>" when
  another live review reported it.
- **Misc** holds findings whose reviews are all dissolved or expired (open ones first).
- A review section shows its open findings by default; fixed/ignored/deferred behind
  "Show N closed". A review with nothing open is collapsed and offers Dissolve.

```
Code Beaver                    [⟳] [⚙]
main · 4 open · 1 running   [+ Review]
───────────────────────────────────────
▸ Running                                  (only when something runs)
  ◌ brisk-otter · claude · 2m      [⨯]
  ◌ Fix CB-0004 · codex · 40s  [Focus]
───────────────────────────────────────
▾ cheery-ibis · 2h · 3 open        [⋯]     review section (Collapsible)
  2 High · 1 Medium · 12 files · ▓▓▓░ 1/4
  ▸ CB-0003  High
    Unwrap on None panics
    src/main.rs:3 · fix running
  ▸ CB-0004  Medium
    Index out of bounds
    src/lib.rs:88 · also in brisk-otter
  Show 1 closed
───────────────────────────────────────
▾ Misc · 1 open
  ▸ CB-0001  Low
    Unused import
    src/compose.rs:6
```

Section menu `[⋯]`: Select (bulk mode: Dispatch… · Mark resolved · Ignore · Defer), Open review,
Rename, Export report, Resolve all & dissolve, Dissolve.

## 3. Views

### 3.1 Header
Branch (truncated), open count (`Badge`, warning when > 0), running count (`Spinner`),
`IconButton` refresh and settings, primary **+ Review**.

### 3.2 Finding rows (two lines + meta)
`ID  Severity` · title · `file:line` and status (fix running/done/failed, deferred, "also in").
Severity is a `Badge` tone, never colour alone. Press opens the detail. In Select mode each row
gains a checkbox.

### 3.3 Finding detail
- Header: `ID · title`, badges (severity, state, type, fix status), Previous/Next within the
  section it came from.
- `Tabs`: **Overview** (Problem `Markdown`, Evidence `CodeView` with language from the file
  extension, Rule, Recommended fix `Markdown`, Risks) · **Steering** (directive `Textarea`,
  which fix is sent, preview of exactly what an agent receives) · **History** (timeline with
  `RelativeTime`, git line history).
- `Toolbar`: **Dispatch fix…** (primary) · Open file · Mark resolved · ⋯ (Ignore/Restore, Defer
  to issue, Copy, Check if still present, Apply patch when one exists, Explain when available).

### 3.4 Review detail
Summary (`Markdown`), steering compliance badge, Changes (`List`: file + purpose), its findings
(rows as §3.2), full report (`Markdown`, collapsed), inline rename, **Resolve all & dissolve**,
Dissolve, **Export report** (English/French).

### 3.5 New review
1. **What**: scope `Select`; vs-base scopes get a base `Select` fed by `review.refs` (default
   marked); a range `Input` for commits.
2. **Preview** (debounced): changed files with `+/−`, selectable to narrow `paths`; skipped
   binary/oversized files listed; fingerprint kept so Start refuses a changed source.
3. **Who and why**: reviewer `Select` (default reviewer first), name, focus `Textarea`.
Primary **Start review**; back on the panel the reviewer shows in Running.

### 3.6 Dispatch
Findings being sent (fix choice editable per finding), agent `Select`, mode (one agent per
finding · one agent planning all · check if still present), new worktree `Switch`, collapsed
`CodeView` of the exact prompt. Primary **Send to <agent>**; result lists started agents with
Focus and failures with reasons.

### 3.7 Settings
**Reviews** (base branch, default reviewer), **Retention** (finding days, review dissolve days,
validation hints), **Data** (location, Reset this checkout, Purge — two-step), **Daemon**
(version, pid, socket, binary).

## 4. Orca integration

| Surface | Today | Redesign |
|---|---|---|
| Status bar | `N open` | `N open`, running tone; click runs the open command |
| Commands | declared, **never registered** | `Code Beaver: open`, `New review`, `Review uncommitted changes now`, `Next open finding` (`orca.commands.register` in the worker) |
| Notifications | report-file fallback only | review published (counts), reviewer ended without publishing, fixer done/failed |
| Terminals | launched only | **Focus** (`terminal.focus`) from Running and from a finding's fix status — only on the user's click |
| Editor | `editor.open` | same (no line parameter in Orca's API; the line is shown beside the action) |

## 5. Additions (all in scope, in this order)

Each needs daemon work (method in `crates/code-beaver/src/engine.rs`, logic in `crates/cb-core`),
an e2e check in `scripts/e2e.sh`, a worker test case and a panel scenario.

1. **Export report**: the stored review report as Markdown under `docs/reports/`, English or
   French (`review.export`). Source of the format: `report.rs` (`render_report`).
2. **Check if still present**: dispatch mode `check` with an "assess, don't fix" prompt; the
   agent answers `code-beaver assess <ID> present|absent --note …` (new CLI command + method;
   `Finding.assessment` already exists in the model).
3. **Patch preview / apply** for findings carrying an executable unified patch (port the exact
   patch rules from the old TypeScript `patches` module: context must match exactly, files must
   be unchanged since preview, attempts recorded in `patchAttempts`).
4. **Copy finding**: needs a clipboard API in panels — check the `orca` typings; if none, a
   read-only `Textarea` with the structured excerpt to select from.
5. **Explain / guides** (Plannotator): optional; the action is removed, not disabled, when the
   `plannotator` CLI is not installed.
6. **Model choice** for dispatch where the host exposes it.

## 6. Delivery and verification

Order: panel shell + hierarchy (§2) → finding detail → review detail → new review → dispatch →
settings → Orca integration (§4) → additions (§5) one by one.

Every step: `scripts/check.sh` green (Rust tests, daemon e2e, worker loads under Node, `orca
plugin validate`, `orca plugin check` scenarios, `orca plugin test`). Add `panel.check.ts`
scenarios per view: empty, busy, long text, overlapping reviews, Misc only, error.

**Never touch the owner's Orca UI or installation**: no `orca plugin open`, `shot`, `install`,
`update`, `enable`, `disable`, `restart`, `dev load`/`dev watch`, no `orca open`, nothing that
focuses, shows or switches anything. `check` and `test` render headlessly and are fine. The
owner reviews visuals and reinstalls.

## 7. Decisions (owner, 2026-11-30)

1. One scrolling panel, hierarchy reviews → findings, with Misc as the catch-all.
2. Two-line finding rows (not a table): the planner's recommendation for the narrow sidebar;
   the owner had no preference. Easy to revisit after the first visual review.
3. Every addition in §5 is in scope.
4. No interference with the running Orca UI; headless checks only.
