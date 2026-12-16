import type { TestingAdvice } from "./testing-advice.ts"
export type { TestingAdvice } from "./testing-advice.ts"
/** Shared server/UI/browser contract for one checkout-scoped review workspace. */

export type Severity = "High" | "Medium" | "Low"

export interface CodeHistoryResult {
  status: "available" | "unavailable" | "uncommitted"
  note: string
  commits: { hash: string; author: string; date: string; message: string }[]
}

export type FindingState = "open" | "fixed" | "ignored" | "deferred"

export type ReviewScope =
  | { mode: "working-tree"; base: string; paths?: string[] }
  | { mode: "branch"; base: string; paths?: string[] }
  | { mode: "commit"; range: string; paths?: string[] }
  | {
      mode: "all-vs-base" | "uncommitted" | "committed-vs-base" | "range" | "snapshot"
      base: string
      paths?: string[]
      range?: string
    }

export interface FindingLocation {
  file: string
  line: number | string
}

/** Which fix a dispatch sends: the report's Fix Suggestion, or the user's verbatim steering (the custom directive). */
export type FixChoice = "recommended" | "steering"

export interface FixDirective {
  kind: "proposed" | "custom"
  text: string
  updatedAt: number
}

export interface UnifiedPatch {
  /** Complete, file-scoped unified diff; never inferred from arbitrary prose. */
  diff: string
  sourceReviewId: string
  createdAt: number
}

export interface FindingOccurrence {
  reviewId: string
  sessionId: string
  at: number
  sourceFingerprint?: string
}

export interface FindingHistoryEntry {
  state: FindingState
  actor: string
  reason?: string
  evidence?: string
  at: number
}

export interface ReviewFinding extends FindingLocation {
  explainer?: import("./explainer").ExplainerRecord
  risks?: string[]
  resolution?: { kind: "reported" | "checked"; actor: string; at: number }
  assessment?: { outcome: "present" | "absent" | "unknown"; actor: string; at: number; explanation?: string }
  id: string
  severity: Severity
  title: string
  type: "bug" | "security" | "logic" | "standards" | "unspecified"
  context: string
  problem: string
  violation: string
  proposedFix: string
  state: FindingState
  version: number
  createdAt: number
  lastFixedAt?: number
  history: FindingHistoryEntry[]
  occurrences: FindingOccurrence[]
  /** Defaults to "recommended"; "steering" sends `directive.text` verbatim. */
  fixChoice: FixChoice
  directive?: FixDirective
  patch?: UnifiedPatch
  deferred?: { path: string; createdAt: number }
}

export interface ReviewSummary {
  counts: Record<Severity, number>
  findingIds: string[]
  statement?: string
}

export type ReviewFindingDraft = Pick<
  ReviewFinding,
  "file" | "line" | "severity" | "title" | "type" | "context" | "problem" | "violation" | "proposedFix"
> & { patch?: UnifiedPatch; risks?: string[] }

/** All new publications are bound to a captured review source. */
export type ReviewKind = "review"

export interface ReviewPublication {
  name?: string
  focus?: string
  dissolveAt?: number
  dissolvedAt?: number
  expectedEpoch?: number
  fullReport?: string
  exportDocument?: string
  id: string
  kind?: ReviewKind
  sourceRequestId?: string
  checkoutId: string
  sourceSessionId: string
  scope: ReviewScope
  baseRef?: string
  headRef?: string
  sourceFingerprint: string
  capturedPatch: string
  changedFiles: string[]
  createdAt: number
  expiresAt: number
  summary: Pick<ReviewSummary, "statement">
  /** The report's Testing Advice items (plain or actionable), kept for dispatch packets and the report. */
  testingAdvice?: TestingAdvice[]
  /** The report's Steering Compliance and Changes Overview, kept for the sidebar summary and report view. */
  steering?: ReportSteering
  changes?: ReportChange[]
  findings: ReviewFindingDraft[]
}

export interface ReportSteering {
  detected: boolean
  status: "Pass" | "Warn" | "Fail"
  note?: string
}

export interface ReportChange {
  file: string
  purpose: string
}

export interface ReviewRequest {
  name?: string
  focus?: string
  id: string
  sessionId: string
  scope: "all-vs-base" | "uncommitted" | "committed-vs-base" | "range" | "snapshot" | "conversation"
  range?: string
  status: "queued" | "running" | "uncertain" | "completed" | "failed" | "cancelled"
  snapshot?: CapturedReviewSource
  createdAt: number
  message: string
}

export interface CapturedReviewSource {
  scope: ReviewScope
  baseRef?: string
  headRef: string
  sourceFingerprint: string
  capturedPatch: string
  changedFiles: string[]
  /** Binary or oversized files left out of the captured text patch. */
  skippedFiles?: string[]
  capturedAt: number
}

export interface CheckoutSettings {
  explainerOutputs?: import("./explainer").ExplainerOutput[]
  findingRetentionDays?: number
  reviewDissolveDays?: number
  reviewerId?: string
  planAgent?: string
  taskAgent?: string
  fixNowAgent?: string
  base?: string
  display?: { mascot?: boolean; motion?: boolean }
  /** Exported report language under docs/reports/ (headings follow the fixed EN/FR structures). */
  reportLanguage?: "english" | "french"
  /** Restricts the dispatch sheet's model picker to these provider IDs; empty/absent shows every known provider. */
  dispatchModelProviders?: string[]
}

export interface ReviewSnapshot {
  name?: string
  focus?: string
  dissolveAt?: number
  dissolvedAt?: number
  fullReport?: string
  exportDocument?: string
  id: string
  kind?: ReviewKind
  sourceRequestId?: string
  checkoutId: string
  sourceSessionId: string
  scope: ReviewScope
  baseRef?: string
  headRef?: string
  sourceFingerprint: string
  capturedPatch: string
  changedFiles: string[]
  createdAt: number
  expiresAt: number
  summary: ReviewSummary
  testingAdvice?: TestingAdvice[]
  steering?: ReportSteering
  changes?: ReportChange[]
  /** Publication-local report evidence; current dispositions/directives live in checkout findings. */
  findings: ReviewFinding[]
}

export interface FindingDispositionInput {
  checkoutId: string
  findingId: string
  expectedVersion: number
  /** "open" restores an ignored finding to the inbox. */
  state: FindingState
  reason?: string
}

export type DispatchTarget = "interactive" | "task"

/** Receipt destinations: legacy batch targets, the legacy Fix Now route, and agent-run tasks. */
export type HandoffTarget = DispatchTarget | "plan" | "berlioz" | "build" | "agent"

/** A host model reference: provider, model id and optional variant. */
export interface DispatchModel {
  providerID: string
  modelID: string
  variant?: string
}

export type DispatchTaskState = "pending" | "running" | "waiting" | "done" | "failed" | "cancelled"

/** One finding's run: a child session of the user's chat, started the moment the user clicked. */
export interface DispatchTask {
  findingId: string
  /** The finding version pinned at send. */
  version: number
  state: DispatchTaskState
  /** The child session, set when it exists. */
  sessionId?: string
  /** `pid:uuid` of the plugin process that runs this task; recovery leaves live foreign owners alone. */
  owner?: string
  startedAt?: number
  endedAt?: number
  error?: string
  /** First 500 characters of the child's final text. */
  resultExcerpt?: string
}

/**
 * One user-initiated dispatch. New records run each finding as a plugin-owned child session
 * (`tasks`); legacy records posted a prompt in the user's own session (`target`).
 */
export interface DispatchRecord {
  id: string
  actionId: string
  sourceSessionId: string
  /** Legacy records only. */
  target?: HandoffTarget
  /** The agent and model every task of this dispatch runs with. */
  agent?: string
  model?: DispatchModel
  /** Checkout epoch at send. */
  epoch?: number
  tasks?: DispatchTask[]
  ids: string[]
  versions: Record<string, number>
  at: number
  /** Legacy hand-offs only: "uncertain" means the host did not confirm the prompt. */
  status: "sent" | "uncertain"
  error?: string
}

/** Progress projected from plugin-owned child-session tasks. */
export type ImplementerStatus = "queued" | "running" | "completed" | "blocked" | "failed" | "cancelled"

export interface ImplementerRunStatus {
  findingId: string
  status: ImplementerStatus
  runId: string
  taskId?: string
  revision: number
}

export interface GitRef {
  name: string
  kind: "local" | "remote" | "tag"
  sha: string
  /** The remote's default branch (its `HEAD` symref). */
  default?: true
}

export interface FileChangeStats {
  path: string
  added: number
  removed: number
}

export interface PatchAttempt {
  id: string
  findingId: string
  findingVersion: number
  sourceSessionId: string
  diffHash: string
  files: { file: string; before: string; after: string }[]
  status: "applying" | "uncertain" | "applied" | "failed"
  createdAt: number
}

export interface BrowserReviewLink {
  id: string
  checkoutId: string
  sourceSessionId: string
  reviewId: string
  sourceFingerprint: string
  kind: "finding-guide" | "worktree-review"
  createdAt: number
  expiresAt: number
  findingId?: string
  findingVersion?: number
  status?: "preparing" | "uncertain" | "ready" | "answered" | "failed"
  artifact?: string
  artifactRoot?: string
  guideHash?: string
  feedbackIds?: string[]
  feedbackHashes?: Record<string, string>
  versions?: Record<string, number>
  acknowledgements?: BrowserLaunchAcknowledgement[]
}

export interface BrowserLaunchAcknowledgement {
  acknowledgementID: string
  status: "ready" | "failed" | "uncertain"
  /** Actual tool/CLI outcome; queue admission is not launch evidence. */
  evidence: string
  viewer?: { sessionID?: string; url?: string }
  at: number
}

export type BrowserLaunchInput = Omit<BrowserLaunchAcknowledgement, "at"> & {
  requestID: string
  sourceFingerprint: string
}
