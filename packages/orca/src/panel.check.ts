// Scenarios for `orca plugin check .` (and, for the owner, `orca plugin shot . --scenario <name>`):
// every view × the data sets that stress it: empty, busy, long text, overlapping reviews,
// Misc only, error. Stand-in worker answers; the view comes from the panel's persisted route.
import { defineCheck, hostError } from 'orca/testing'
import type { CheckScenario } from 'orca/testing'
import type { FindingDetail, FindingRow, ReviewDetail, ReviewRow, WorkspaceState } from './protocol.ts'

const NOW = 1793306950171
const HOUR = 3_600_000

export const base: WorkspaceState = {
  scope: { checkoutId: 'checkout-1', canonicalDirectory: '/Users/someone/projects/example', scopeRef: 'refs/heads/dev' },
  revision: 3,
  epoch: 0,
  settings: {},
  reviews: [],
  findings: [],
  requests: [],
  tasks: {},
  agents: ['claude', 'codex', 'opencode'],
  companions: [
    {
      host: 'opencode', connection: 'conn-2', version: 'code-beaver-opencode', agents: ['build', 'Sherlock'], models: [],
      sessions: [
        { id: 'ses_1', title: 'Refactor the store', agent: 'build', busy: false, updatedAt: NOW - HOUR },
        { id: 'ses_2', title: 'Long-running migration', agent: 'build', busy: true, updatedAt: NOW - 60_000 },
      ],
    },
  ],
  connections: ['conn-1', 'conn-2'],
  capabilities: { explain: true, models: [], focus: true, resume: true },
}

const finding = (id: string, severity: FindingRow['severity'], title: string, file: string, line: number, reviewIds: string[], extra: Partial<FindingRow> = {}): FindingRow => ({
  id, state: 'open', severity, type: 'bug', title, file, line, version: 1, occurrences: reviewIds.length, reviewIds,
  fixChoice: 'recommended', hasDirective: false, hasPatch: false, createdAt: NOW - 2 * HOUR, ...extra,
})

const review = (id: string, name: string, ids: string[], hoursAgo: number, extra: Partial<ReviewRow> = {}): ReviewRow => ({
  id, name, createdAt: NOW - hoursAgo * HOUR, available: true, statement: 'Two risky changes in the store.',
  counts: { High: 1, Medium: 1, Low: 1 }, findingIds: ids, baseRef: 'origin/main', changedFiles: 12, scope: { mode: 'all-vs-base' },
  steering: { detected: true, status: 'Warn' }, ...extra,
})

const LONG = 'Session authorization compares a non-canonical checkout directory and lets a foreign worktree read findings it does not own, even after a reset epoch'
const DEEP = 'crates/code-beaver/src/very/deep/module/with/many/levels/checkout-store.adapter.rs'

export const busy: WorkspaceState = {
  ...base,
  reviews: [review('review-1', 'cheery-ibis', ['CB-0001', 'CB-0002', 'CB-0003', 'CB-0004'], 2)],
  findings: [
    finding('CB-0001', 'High', 'Unwrap on None panics', 'src/main.rs', 3, ['review-1'], { hasPatch: true }),
    finding('CB-0002', 'Medium', 'Retry receipt is dropped on epoch mismatch', 'src/task-runner.rs', 88, ['review-1'], { fixChoice: 'steering', hasDirective: true }),
    finding('CB-0003', 'Low', 'Unused import', 'src/compose.rs', 6, ['review-1'], { assessment: { outcome: 'absent', actor: 'claude', at: NOW - HOUR, explanation: 'Removed in a later commit.' } }),
    finding('CB-0004', 'Low', 'Typo in a log message', 'src/log.rs', 12, ['review-1'], { state: 'fixed', version: 3 }),
  ],
  requests: [
    {
      id: 'review-request-1', name: 'brisk-otter', scope: 'uncommitted', status: 'running', message: 'Running with Sherlock · 4 files · base HEAD',
      createdAt: NOW - 120_000, changedFiles: 4, agent: 'Sherlock', host: 'opencode', model: 'anthropic/claude-sonnet', hostSessionId: 'ses_9', claimant: 'conn-2',
    },
    { id: 'review-request-2', name: 'quiet-heron', scope: 'snapshot', status: 'queued', message: 'Waiting for opencode to start the reviewer.', createdAt: NOW - 20_000, host: 'opencode', agent: 'Sherlock' },
  ],
  tasks: { 'CB-0002': { recordId: 'dispatch-1', agent: 'codex', mode: 'agent', state: 'running', terminalId: 't1', startedAt: NOW - 40_000 } },
}

const long: WorkspaceState = {
  ...busy,
  scope: { ...base.scope, scopeRef: 'refs/heads/feature/very-long-branch-name-for-layout-checks-in-a-narrow-sidebar' },
  reviews: [review('review-1', 'a-review-name-that-someone-typed-to-describe-everything-it-covers-in-detail', ['CB-0001', 'CB-0002'], 30, { changedFiles: 1234, focus: LONG })],
  findings: [
    finding('CB-0001', 'High', LONG, DEEP, 2140, ['review-1'], { hasPatch: true, fixChoice: 'steering', hasDirective: true }),
    finding('CB-0002', 'Medium', `${LONG} (second)`, `${DEEP}.backup`, 9999, ['review-1']),
  ],
  requests: [{ ...busy.requests[0]!, name: `${LONG} review` }],
  tasks: { 'CB-0001': { recordId: 'dispatch-1', agent: 'qwen-code', mode: 'check', state: 'running', terminalId: 't1', startedAt: NOW - 3 * HOUR } },
}

// CB-0002 is reported by both reviews: shown once, under the newer, "also in" the older.
export const overlapping: WorkspaceState = {
  ...base,
  reviews: [review('review-old', 'brisk-otter', ['CB-0001', 'CB-0002'], 26), review('review-new', 'cheery-ibis', ['CB-0002', 'CB-0003'], 1)],
  findings: [
    finding('CB-0001', 'High', 'Unwrap on None panics', 'src/main.rs', 3, ['review-old']),
    finding('CB-0002', 'Medium', 'Index out of bounds', 'src/lib.rs', 88, ['review-old', 'review-new']),
    finding('CB-0003', 'Low', 'Unused import', 'src/compose.rs', 6, ['review-new'], { state: 'ignored' }),
  ],
}

// Every review dissolved: everything sits in Misc, open ones first.
export const misc: WorkspaceState = {
  ...base,
  reviews: [review('review-1', 'cheery-ibis', ['CB-0001', 'CB-0002'], 400, { available: false, dissolvedAt: NOW - 24 * HOUR })],
  findings: [
    finding('CB-0001', 'Low', 'Unused import', 'src/compose.rs', 6, ['review-1']),
    finding('CB-0002', 'High', 'Unwrap on None panics', 'src/main.rs', 3, ['review-1'], { state: 'deferred' }),
  ],
}

function explainer(row: FindingRow, long: boolean) {
  const line = Number(row.line)
  return {
    actor: 'claude',
    createdAt: NOW - HOUR,
    outputs: { html: `.code-beaver/explainers/${row.id}.html`, excalidraw: `.code-beaver/explainers/${row.id}.excalidraw` },
    spec: {
      summary: long ? `${LONG}\n\n- ${LONG}` : 'A retry receipt is written **before** the epoch check, so a reset drops it and the retry runs twice.',
      frames: [],
      flow: {
        nodes: [{ id: 'a', label: 'Retry arrives', kind: 'start' }, { id: 'b', label: 'Epoch still current?', kind: 'decision' }, { id: 'c', label: 'Receipt dropped', kind: 'failure' }],
        edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c', label: 'no' }],
      },
      sequence: [{ from: 'Runner', to: 'Store', message: 'write receipt' }],
      fix: { summary: 'Check the epoch first.', code: 'if epoch != expected { return Err(Stale) }', language: 'rust' },
      reproduce: ['Reset the checkout during a retry'],
    },
    frames: [
      { file: 'src/task-runner.rs', line: line - 4, role: 'entry', title: 'retry() is called', start: line - 7, code: ['fn retry(&self) {', '    let receipt = self.receipt();', '    self.store.write(receipt);', '    // …', '    if self.epoch != expected {'], language: 'rust' },
      { file: 'src/task-runner.rs', line, role: 'failure', title: 'epoch mismatch drops the receipt', note: long ? LONG : 'The receipt was already written.', start: line - 2, code: ['    if self.epoch != expected {', '        return', '        drop(receipt) // here', '    }'], language: 'rust' },
    ],
  }
}

/** Answers are JSON: no undefined fields. */
const json = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T

function detail(row: FindingRow, long = false): FindingDetail {
  return json({
    ...row,
    context: long ? Array.from({ length: 40 }, (_, i) => `    let value_${i} = checkout.directory().canonicalize().unwrap(); // ${LONG}`).join('\n') : 'x.unwrap();',
    problem: long ? `${LONG}. **Repeated:** ${LONG}` : 'Always panics at runtime when `x` is `None`.',
    violation: 'No panics in main paths (`docs/steering/errors.md`).',
    proposedFix: long ? `1. ${LONG}\n2. ${LONG}\n\n\`\`\`rust\nif let Some(x) = x { use(x) }\n\`\`\`` : 'Handle the `None` case with `if let`.',
    directive: row.hasDirective ? { kind: 'custom', text: 'Return a typed error instead; keep the public API.', updatedAt: NOW - HOUR } : undefined,
    history: [
      { state: 'open', actor: 'review', reason: 'Reported', at: row.createdAt },
      ...(row.state !== 'open' ? [{ state: row.state, actor: 'user', reason: long ? LONG : 'Resolved by the user in Orca', at: NOW - HOUR }] : []),
    ],
    risks: ['Crashes the daemon', ...(long ? [LONG] : [])],
    patch: row.hasPatch ? { diff: 'diff --git a/src/main.rs b/src/main.rs\n--- a/src/main.rs\n+++ b/src/main.rs\n@@ -3 +3 @@\n-    x.unwrap();\n+    let _ = x;\n', sourceReviewId: 'review-1', createdAt: NOW } : undefined,
    excerpt: `## ${row.id} · ${row.severity} · ${row.title}\n\n- Location: \`${row.file}:${row.line}\``,
    explainer: row.id === 'CB-0002' ? explainer(row, long) : undefined,
  })
}

function reviewDetail(row: ReviewRow, long = false): ReviewDetail {
  return json({
    id: row.id, name: row.name, focus: row.focus, createdAt: row.createdAt, dissolvedAt: row.dissolvedAt,
    fullReport: `# Code Review\n\n## Summary\n\n> ${row.statement}\n\n## Findings\n\n### High - src/main.rs: Unwrap on None panics\n`,
    scope: { mode: row.scope.mode }, baseRef: row.baseRef, headRef: '0123456789abcdef0123456789abcdef01234567',
    changedFiles: Array.from({ length: row.changedFiles }, (_, i) => `src/file-${i}.rs`),
    summary: { counts: row.counts, findingIds: row.findingIds, statement: long ? `${LONG} ${LONG}` : row.statement },
    steering: { detected: true, status: row.steering?.status ?? 'Pass', note: long ? LONG : 'AGENTS.md read; one rule bent.' },
    changes: [{ file: long ? DEEP : 'src/main.rs', purpose: long ? LONG : 'Entry point' }],
    testingAdvice: ['cargo test', { label: 'Parse errors are handled', command: 'cargo test parse', prompt: 'Add a unit test that feeds "x" to the parser' }, { label: long ? LONG : 'Fuzz the retry path', prompt: 'Write a property test for retries across a reset' }],
  })
}

const refs = { refs: [{ name: 'main', kind: 'branch', sha: 'a', default: true }, { name: 'origin/main', kind: 'remote', sha: 'a' }, { name: 'dev', kind: 'branch', sha: 'b' }] }
const preview = (files: number) => ({
  sourceFingerprint: 'fp', changedFiles: Array.from({ length: files }, (_, i) => `src/file-${i}.rs`), baseRef: 'origin/main',
  files: Array.from({ length: files }, (_, i) => ({ path: i === 0 ? DEEP : `src/file-${i}.rs`, added: 10 * i, removed: i })),
  skippedFiles: files > 3 ? ['assets/logo.png'] : [],
})
const daemon = { protocol: 1, version: '0.1.0', pid: 4242, binary: '/Applications/Orca.app/plugins/code-beaver/bin/code-beaver', socket: '/Users/someone/Library/Application Support/code-beaver/daemon.sock', database: '/Users/someone/Library/Application Support/code-beaver/code-beaver.sqlite' }

export type Data = { state: WorkspaceState | Error; long?: boolean; files: number }
const sets: Record<string, Data> = {
  empty: { state: base, files: 0 },
  busy: { state: busy, files: 3 },
  long: { state: long, long: true, files: 40 },
  overlapping: { state: overlapping, files: 2 },
  misc: { state: misc, files: 1 },
  error: { state: new Error('The Code Beaver daemon went away; try again'), files: 0 },
}

export function requests(data: Data) {
  const s = data.state
  const state = s instanceof Error ? null : s
  const fail = (message: string) => () => {
    throw hostError('action_failed', message)
  }
  return {
    'workspace.state': state ?? fail(s instanceof Error ? s.message : ''),
    'finding.get': (input: { findingId: string }) => {
      const row = state?.findings.find((f) => f.id === input.findingId)
      if (!row) throw hostError('action_failed', 'Finding expired or unavailable')
      return detail(row, data.long)
    },
    'review.get': (input: { reviewId: string }) => {
      const row = state?.reviews.find((r) => r.id === input.reviewId)
      if (!row) throw hostError('action_failed', 'Review expired or unavailable')
      return reviewDetail(row, data.long)
    },
    'review.refs': state ? refs : fail('Git is unavailable'),
    'review.preview': state ? (data.files ? preview(data.files) : fail('No changes to review in this scope')) : fail('Git is unavailable'),
    'daemon.status': state ? daemon : fail('The Code Beaver daemon went away; try again'),
    'dispatch.preview': (input: { ids: string[] }) => ({ launches: input.ids.map((id) => ({ findingIds: [id], title: `Fix ${id}`, prompt: `Code Beaver dispatched this finding to you.\n\nFinding ID: ${id}` })) }),
  }
}

function firstIds(data: Data) {
  const s = data.state
  if (s instanceof Error) return { finding: 'CB-0001', review: 'review-1', open: ['CB-0001'] }
  const open = s.findings.filter((f) => f.state === 'open').map((f) => f.id)
  return { finding: s.findings[0]?.id ?? 'CB-0001', review: s.reviews.at(-1)?.id ?? 'review-1', open: open.length ? open : ['CB-0001'] }
}

const VIEWS = ['home', 'finding', 'review', 'launch', 'settings'] as const

const scenarios: Record<string, CheckScenario> = {}
for (const [name, data] of Object.entries(sets)) {
  const ids = firstIds(data)
  for (const view of VIEWS) {
    scenarios[view === 'home' ? name : `${view}-${name}`] = {
      requests: requests(data),
      persisted: { workspace: { route: view, findingId: ids.finding, reviewId: ids.review, navIds: ids.open } },
    }
  }
}
scenarios['launch-no-companion'] = {
  requests: requests({ state: { ...base, companions: [] }, files: 2 }),
  persisted: { workspace: { route: 'launch' } },
}
scenarios['claim-orphaned'] = {
  requests: requests({
    state: { ...busy, requests: [{ ...busy.requests[0]!, status: 'uncertain', hostSessionId: null, claimant: 'conn-9', message: 'Claimed; the reviewer is starting.' }] },
    files: 0,
  }),
}
scenarios['daemon-missing'] = { requests: { 'workspace.state': () => { throw hostError('action_failed', 'The code-beaver daemon is not installed. Build it (scripts/build-orca.sh) or set its path in Code Beaver settings.') } } }
scenarios['no-workspace'] = { requests: { 'workspace.state': () => { throw hostError('action_failed', 'No workspace is focused; open a workspace to use Code Beaver') } } }

export default defineCheck(scenarios)
