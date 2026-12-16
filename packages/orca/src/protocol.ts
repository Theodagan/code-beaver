// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
// The worker forwards most requests to the Code Beaver daemon (`code-beaver`, Rust) and keeps
// only what is Orca's: the focused workspace, agent launches, terminals, notifications.
export {}

export type Scope = 'all-vs-base' | 'uncommitted' | 'committed-vs-base' | 'range' | 'snapshot'
export type Severity = 'High' | 'Medium' | 'Low'
export type FindingState = 'open' | 'fixed' | 'ignored' | 'deferred'
export type DispatchMode = 'task' | 'plan' | 'check'
export type ExportLanguage = 'en' | 'fr'

export interface Assessment {
  outcome: 'present' | 'absent' | 'unknown'
  actor: string
  at: number
  explanation?: string
}

export interface FindingRow {
  id: string
  state: FindingState
  severity: Severity
  type: string
  title: string
  file: string
  line: number | string
  version: number
  occurrences: number
  reviewIds: string[]
  fixChoice: 'recommended' | 'steering'
  hasDirective: boolean
  hasPatch: boolean
  createdAt: number
  resolution?: { kind: string; actor: string; at: number } | null
  assessment?: Assessment | null
}

export interface ReviewRow {
  id: string
  name?: string
  focus?: string
  createdAt: number
  dissolveAt?: number
  dissolvedAt?: number
  available: boolean
  statement?: string
  counts: Record<string, number>
  findingIds: string[]
  baseRef?: string
  changedFiles: number
  scope: { mode: string }
  steering?: { detected: boolean; status: string; note?: string } | null
  sourceRequestId?: string | null
}

export interface RequestRow {
  id: string
  name?: string
  scope: string
  status: 'queued' | 'running' | 'uncertain' | 'completed' | 'failed' | 'cancelled'
  message: string
  createdAt: number
  changedFiles?: number
  agent?: string | null
  terminalId?: string | null
  /** The companion host running it (e.g. "opencode"), the model asked for, the existing session
   *  it was sent into, the host session running it, and the connection that claimed it. */
  host?: string | null
  model?: string | null
  intoSession?: string | null
  hostSessionId?: string | null
  claimant?: string | null
}

export interface CompanionSession {
  id: string
  title?: string
  agent?: string
  busy?: boolean
  updatedAt?: number
}

/** A host plugin (e.g. opencode) that runs reviews for this checkout. */
export interface Companion {
  host: string
  connection: string
  version: string
  agents: string[]
  models: string[]
  sessions: CompanionSession[]
}

export interface TaskRow {
  recordId: string
  agent?: string
  model?: string | null
  /** `agent` (one fixer per finding), `plan` or `check`. */
  mode?: string
  state: 'pending' | 'running' | 'done' | 'failed' | 'cancelled'
  terminalId?: string | null
  startedAt?: number | null
  endedAt?: number | null
  error?: string | null
}

/** What this Orca offers the panel beyond the daemon. */
export interface Capabilities {
  /** Findings offer Explain (a visual explainer an agent writes; always true since it needs no extra tool). */
  explain: boolean
  /** Models dispatch can choose from; empty when the host cannot pass a model to an agent. */
  models: string[]
  /** Orca can focus a terminal (host API 1.7). */
  focus: boolean
  /** Orca can open an agent session by id (`agent.resume`, host API 1.8). */
  resume?: boolean
}

export interface WorkspaceState {
  scope: { checkoutId: string; canonicalDirectory: string; scopeRef: string }
  revision: number
  epoch: number
  settings: Record<string, unknown>
  reviews: ReviewRow[]
  findings: FindingRow[]
  requests: RequestRow[]
  tasks: Record<string, TaskRow>
  /** Agent CLIs this Orca can launch, the default reviewer first. */
  agents: string[]
  /** Companion host plugins serving this checkout: reviews run only through them. */
  companions: Companion[]
  /** Every connected host connection, to tell a claim whose host went away. */
  connections: string[]
  capabilities: Capabilities
  maintenanceError?: { message: string; at: number } | null
}

export interface ExplainerSpec {
  summary: string
  frames: { file: string; line: number; endLine?: number; role: string; title: string; note?: string }[]
  flow?: { nodes: { id: string; label: string; kind?: string }[]; edges: { from: string; to: string; label?: string }[] }
  sequence?: { from: string; to: string; message: string }[]
  fix?: { summary: string; code?: string; language?: string }
  reproduce?: string[]
}

/** A frame with the real code the daemon read around it (`start` is the first line number). */
export interface ExplainerFrame {
  file: string
  line: number
  endLine?: number
  role: string
  title: string
  note?: string
  start: number
  code: string[]
  language: string
}

/** A finding's visual explainer, published by an agent and rendered by the daemon. */
export interface Explainer {
  spec: ExplainerSpec
  frames: ExplainerFrame[]
  /** Checkout-relative files written for it, by format (html, excalidraw, markdown). */
  outputs: { html?: string; excalidraw?: string; markdown?: string }
  actor: string
  createdAt: number
}

/** Testing advice: plain text, or actionable with a command to run and/or a prompt for an agent. */
export type TestingAdvice = string | { label: string; command?: string; prompt?: string }

export interface FindingDetail extends FindingRow {
  context: string
  problem: string
  violation: string
  proposedFix: string
  directive?: { kind: string; text: string; updatedAt: number }
  history: { state: string; actor: string; reason?: string; evidence?: string; at: number }[]
  risks?: string[]
  deferred?: { path: string; createdAt: number }
  patch?: { diff: string; sourceReviewId: string; createdAt: number }
  /** The structured Markdown excerpt people copy. */
  excerpt: string
  explainer?: Explainer
}

export interface ReviewDetail {
  id: string
  name?: string
  focus?: string
  createdAt: number
  dissolvedAt?: number
  fullReport?: string
  scope: { mode: string; base?: string; range?: string; paths?: string[] }
  baseRef?: string
  headRef?: string
  changedFiles: string[]
  summary: { counts: Record<string, number>; findingIds: string[]; statement?: string }
  steering?: { detected: boolean; status: string; note?: string }
  changes?: { file: string; purpose: string }[]
  testingAdvice?: TestingAdvice[]
}

export interface PatchPreview {
  findingId: string
  findingVersion: number
  diffHash: string
  files: { file: string; before: string; after: string }[]
  diff: string
}

export interface Launch {
  findingIds: string[]
  title: string
  prompt: string
}

export interface PreviewResult {
  sourceFingerprint: string
  changedFiles: string[]
  skippedFiles?: string[]
  baseRef?: string
  files: { path: string; added: number; removed: number }[]
}

export type LineHistory = { status: string; note: string; commits: { hash: string; author: string; date: string; message: string }[] }

/** Where the worker asks open panels to go (commands, the status bar). */
export type Navigate = { to: 'home' } | { to: 'launch' } | { to: 'finding'; findingId: string }

type Versioned = { findingId: string; expectedVersion: number }
type ReviewInput = { scope: Scope; base?: string; range?: string; paths?: string[] }
type ReviewTarget = { host?: string; agent?: string; model?: string; intoSession?: string }

declare module 'orca' {
  interface PluginRequests {
    'workspace.state': { output: WorkspaceState }
    'finding.get': { input: { findingId: string }; output: FindingDetail }
    'finding.history': { input: { findingId: string }; output: LineHistory }
    'finding.open': { input: { findingId: string }; output: { opened: boolean } }
    'finding.resolve': { input: { findings: Versioned[] }; output: { results: { findingId: string; resolved: boolean; error?: string }[] } }
    'finding.directive': { input: Versioned & { text: string }; output: unknown }
    'finding.disposition': { input: Versioned & { state: 'ignored' | 'open'; reason?: string }; output: unknown }
    'finding.fixChoice': { input: Versioned & { choice: 'recommended' | 'steering' }; output: unknown }
    'finding.defer': { input: Versioned & { reason?: string }; output: { path: string } }
    'finding.patchPreview': { input: { findingId: string }; output: PatchPreview }
    'finding.patchApply': { input: Versioned & { diffHash: string; files: PatchPreview['files'] }; output: { status: string } }
    'finding.explain': { input: { findingId: string; agent?: string }; output: { terminalId: string } }
    'review.get': { input: { reviewId: string }; output: ReviewDetail }
    'review.preview': { input: ReviewInput; output: PreviewResult }
    'review.start': { input: ReviewInput & ReviewTarget & { instructions?: string; name?: string; expectedFingerprint?: string }; output: { requestId: string; status: string } }
    'review.cancel': { input: { requestId: string }; output: { cancelled: boolean } }
    'review.manage': { input: { reviewId: string; expectedRevision: number; name?: string; dissolve?: boolean }; output: unknown }
    'review.resolveAndDissolve': { input: { reviewId: string }; output: unknown }
    'review.export': { input: { reviewId: string; language: ExportLanguage }; output: { path: string; language: string } }
    'review.refs': { input: Record<string, never>; output: { refs: { name: string; kind: string; sha: string; default?: boolean }[] } }
    'dispatch.preview': { input: { ids: string[]; mode: DispatchMode }; output: { launches: Launch[] } }
    'dispatch.send': {
      input: { ids: string[]; versions: Record<string, number>; agent: string; mode: DispatchMode; newWorktree?: boolean; model?: string }
      output: { launched: number; started: { findingIds: string[]; title: string; terminalId: string }[]; failed: { findingIds: string[]; error: string }[] }
    }
    'dispatch.cancel': { input: { recordId: string; findingId?: string }; output: unknown }
    'terminal.focus': { input: { terminalId: string }; output: { focused: boolean } }
    'session.open': { input: { sessionId: string }; output: unknown }
    'workspace.openFile': { input: { path: string }; output: { opened: boolean } }
    'advice.run': { input: { reviewId: string; index: number }; output: { terminalId: string } }
    'advice.dispatch': { input: { reviewId: string; indexes?: number[]; agent?: string }; output: { terminalId: string; count: number } }
    'agents.setDefault': { input: { agent: string }; output: { agents: string[] } }
    'settings.get': { output: { settings: Record<string, unknown>; base?: string | null } }
    'settings.update': { input: Record<string, unknown>; output: unknown }
    'maintenance.inspect': { output: { token: string; checkoutFindings: number; checkoutReviews: number; blocked: boolean; deletionScope: string } }
    'maintenance.reset': { input: { token: string }; output: unknown }
    'data.purge': { output: unknown }
    'daemon.status': { output: Record<string, unknown> }
  }
  interface PluginPanelEvents {
    'state.changed': { checkoutId: string; open: number; reviews: number; activeReviews: number; scopeRef: string; revision: number }
    navigate: Navigate
    /** The focused Orca workspace changed: the panel drops the previous project's data and reloads. */
    'workspace.focused': { workspaceId: string }
  }
}
