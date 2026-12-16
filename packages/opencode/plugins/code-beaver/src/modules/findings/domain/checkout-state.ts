import type {
  BrowserReviewLink,
  CheckoutSettings,
  DispatchRecord,
  PatchAttempt,
  ReviewFinding,
  ReviewRequest,
  ReviewSnapshot,
} from "../../../contracts/review"
import { deadline, DEFAULT_REVIEW_DISSOLVE_DAYS, retentionMs } from "../../../contracts/review-policy"

export const CHECKOUT_STORE_PREFIX = "code-beaver:v2:checkout:"
export const MAX_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

/** Storage compatibility only. Never admitted as a new publication or exposed as a review. */
type RetiredPublication = Omit<ReviewSnapshot, "kind" | "scope"> & {
  kind?: "audit"
  scope: { mode: "no-diff" }
}
export type StoredPublication = ReviewSnapshot | RetiredPublication

export function capturedReviews(reviews: readonly StoredPublication[]): ReviewSnapshot[] {
  return reviews.filter(
    (review): review is ReviewSnapshot =>
      (review.kind === undefined || review.kind === "review") &&
      review.scope.mode !== "no-diff" &&
      review.sourceFingerprint !== "no-captured-diff",
  )
}

/** Dissolve views with no open members without altering findings or captured evidence. */
export function dissolveEmptyReviews(state: CheckoutState, now: number): void {
  const openIds = new Set(state.findings.filter((finding) => finding.state === "open").map((finding) => finding.id))
  for (const review of capturedReviews(state.reviews)) {
    if (review.dissolvedAt === undefined && !review.summary.findingIds.some((id) => openIds.has(id))) {
      review.dissolvedAt = now
    }
  }
}

/** Project without removing evidence needed by occurrence-linked retention. */
export function reviewState(state: CheckoutState) {
  return { ...state, reviews: capturedReviews(state.reviews) }
}

export interface CheckoutState {
  resolutionReceipts?: { id: string; findingId: string; at: number }[]
  scopeRef?: string
  schema: "code-beaver.checkout/v2"
  checkoutId: string
  canonicalDirectory: string
  revision: number
  nextFindingNumber: number
  reviews: StoredPublication[]
  reviewRequests: ReviewRequest[]
  settings: CheckoutSettings
  findings: ReviewFinding[]
  /** User-initiated interactive hand-offs and child-session tasks, shown as ◐ Sent. */
  dispatches: DispatchRecord[]
  patchAttempts: PatchAttempt[]
  browserReviews: BrowserReviewLink[]
  deferredRequests: {
    id: string
    findingId: string
    status: "uncertain" | "completed"
    path?: string
    createdAt: number
  }[]
  artifacts: { requestId: string; root: string; expiresAt: number }[]
  maintenanceError?: { message: string; at: number }
  /** Long-lived reset counter; bumped on purge, survives store deletion. */
  epoch?: number
}

export interface CheckoutContext {
  /** Caller-visible reset identity, checked under the store's write lock. */
  expectedEpoch?: number
  scopeRef?: string
  checkoutId: string
  canonicalDirectory: string
}

export function initialState(checkout: CheckoutContext): CheckoutState {
  return {
    schema: "code-beaver.checkout/v2",
    checkoutId: checkout.checkoutId,
    canonicalDirectory: checkout.canonicalDirectory,
    ...(checkout.scopeRef ? { scopeRef: checkout.scopeRef } : {}),
    revision: 0,
    nextFindingNumber: 1,
    reviews: [],
    reviewRequests: [],
    settings: {},
    findings: [],
    dispatches: [],
    patchAttempts: [],
    browserReviews: [],
    deferredRequests: [],
    artifacts: [],
  }
}

/**
 * Upgrades older saved shapes in place; returns true when anything changed.
 * - `fixChoice` (added 2026-10): "steering" when a custom directive exists, else "recommended".
 * - Child-session dispatch batches (`agentId`/`childSessionId`, retired 2026-10) are dropped:
 *   dispatch now posts in the user's session, so no child is tracked or stoppable here.
 * - Review requests that ran in a (retired) review child are settled as cancelled: a late
 *   publication from that child is no longer accepted.
 */
export function migrate(state: CheckoutState): boolean {
  let changed = false
  const withChoice = (finding: ReviewFinding) => {
    if (finding.fixChoice === "recommended" || finding.fixChoice === "steering") return
    finding.fixChoice =
      finding.directive?.kind === "custom" && finding.directive.text.trim() ? "steering" : "recommended"
    changed = true
  }
  for (const finding of state.findings) withChoice(finding)
  for (const review of capturedReviews(state.reviews)) {
    if (review.dissolveAt === undefined) {
      review.dissolveAt = deadline(review.createdAt, DEFAULT_REVIEW_DISSOLVE_DAYS)
      changed = true
    }
  }
  for (const review of state.reviews) for (const finding of review.findings) withChoice(finding)
  const records = state.dispatches.filter(
    (entry) => !("agentId" in entry) && !("childSessionId" in entry) && Array.isArray(entry.ids),
  )
  if (records.length !== state.dispatches.length) {
    state.dispatches = records
    changed = true
  }
  for (const request of state.reviewRequests as (ReviewRequest & { childSessionId?: string })[]) {
    if (!("childSessionId" in request)) continue
    if (["queued", "running", "uncertain"].includes(request.status)) {
      request.status = "cancelled"
      request.message =
        "This review ran in a retired review child session that is no longer tracked; its late publication is not accepted. Start a new review."
    }
    delete request.childSessionId
    changed = true
  }
  return changed
}

export function retained(state: CheckoutState, now: number): CheckoutState {
  // The checkout's finding-retention setting, not a fixed 30 days.
  const retention = retentionMs(state.settings)
  if (state.resolutionReceipts)
    state.resolutionReceipts = state.resolutionReceipts.filter((item) => item.at + retention > now)
  state.reviews = state.reviews.filter((review) => review.expiresAt > now)
  for (const review of capturedReviews(state.reviews)) {
    const at = review.dissolveAt ?? deadline(review.createdAt, DEFAULT_REVIEW_DISSOLVE_DAYS)
    if (review.dissolvedAt === undefined && at <= now) review.dissolvedAt = at
  }
  state.reviewRequests = state.reviewRequests.filter((request) => request.createdAt + retention > now)
  for (const request of state.reviewRequests)
    if (request.snapshot && request.snapshot.capturedAt + retention <= now) delete request.snapshot
  const liveReviewIds = new Set(state.reviews.map((review) => review.id))
  const pruneFinding = (finding: ReviewFinding) => {
    let changed = false
    if (finding.resolution && finding.resolution.at + retention <= now) {
      delete finding.resolution
      changed = true
    }
    if (finding.assessment && finding.assessment.at + retention <= now) {
      delete finding.assessment
      changed = true
    }
    finding.occurrences = finding.occurrences.filter((item) => liveReviewIds.has(item.reviewId))
    finding.history = finding.history.filter((item) => item.at + retention > now)
    if (finding.directive && finding.directive.updatedAt + retention <= now) {
      delete finding.directive
      changed = true
    }
    if (finding.patch && finding.patch.createdAt + retention <= now) {
      delete finding.patch
      changed = true
    }
    if (finding.deferred && finding.deferred.createdAt + retention <= now) {
      delete finding.deferred
      changed = true
    }
    if (changed) finding.version += 1
  }
  for (const finding of state.findings) pruneFinding(finding)
  // Snapshots contain copies, not references. Prune their embedded payloads too.
  for (const review of state.reviews) {
    for (const finding of review.findings) pruneFinding(finding)
  }

  state.findings = state.findings.filter((finding) => finding.occurrences.length > 0)
  dissolveEmptyReviews(state, now)
  state.dispatches = state.dispatches.filter((record) => record.at + retention > now)
  state.patchAttempts = state.patchAttempts.filter(
    (attempt) => attempt.createdAt + retention > now || ["applying", "uncertain"].includes(attempt.status),
  )
  state.browserReviews = state.browserReviews.filter(
    (review) => review.expiresAt > now && liveReviewIds.has(review.reviewId),
  )
  state.deferredRequests = state.deferredRequests.filter((request) => request.createdAt + retention > now)
  return state
}
