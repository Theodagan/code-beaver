import { mergeSettings } from "../../../contracts/settings"
import { createHash } from "node:crypto"
import { lstat } from "node:fs/promises"
import path from "node:path"
import {
  deadline,
  DEFAULT_FINDING_RETENTION_DAYS,
  DEFAULT_REVIEW_DISSOLVE_DAYS,
  reviewAvailable,
} from "../../findings/api.ts"
import { createReviewRecord, renderReviewPresentation } from "../../../../report.mjs"
import { generateReviewName } from "../../../contracts/review-names.ts"
import type { CheckoutSettings, ReviewFindingDraft, ReviewPublication, ReviewRequest } from "../../../contracts/review"
import { checkoutOperation, MAX_RETENTION_MS, type CheckoutContext, type ReviewStore } from "../../findings/api.ts"
import { fileStats } from "../domain/file-stats.ts"
import type { AgentDirectory } from "../ports/agent-directory.ts"
import type { ChatSession } from "../ports/chat-session.ts"
import type { RefCatalog } from "../ports/ref-catalog.ts"
import type { SourceCapture } from "../ports/source-capture.ts"

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex")
const active = ["queued", "running", "uncertain"]
type CaptureScope = Exclude<ReviewRequest["scope"], "conversation">

export interface ReviewLaunchInput {
  name?: string
  sessionID: string
  actionID: string
  scope: ReviewRequest["scope"]
  range?: string
  paths?: string[]
  expectedFingerprint?: string
  instructions?: string
}

export interface ReviewPorts {
  store: ReviewStore
  source: SourceCapture
  sessions: ChatSession
  agents: AgentDirectory
  refs: RefCatalog
  resolveReviewer?: (agents: Awaited<ReturnType<AgentDirectory["list"]>>, settings: CheckoutSettings) => string | undefined
  /** Plugin options from opencode.json that provide defaults for checkout settings. */
  pluginOptions?: Partial<CheckoutSettings>
}

/** The review instructions queued in the user's session (the legacy runtime's in-chat contract). */
export function reviewPrompt(input: {
  requestID: string
  scope: ReviewRequest["scope"]
  instructions?: string
  snapshot?: { scope?: { mode: string }; baseRef?: string; sourceFingerprint: string; changedFiles: string[]; skippedFiles?: string[] }
}) {
  const { requestID, snapshot } = input
  return [
    "The user explicitly requested a new code review. Load the code-beaver-review skill and follow its complete workflow.",
    "This is a read-only review request: do not modify source, override finding states, export files, or launch a viewer.",
    `Code Beaver request ID: ${requestID}. Requested scope: ${input.scope}.`,
    ...(input.instructions?.trim() ? [`User-provided review setup:\n${input.instructions}`] : []),
    snapshot?.scope?.mode === "snapshot"
      ? `This is a no-diff review of the code exactly as it is now (fingerprint ${snapshot.sourceFingerprint}). There is no patch and no baseline: inspect whichever files the review focus requires, read them from the checkout, and cite file paths and line numbers. Findings may refer to any existing file in the checkout.`
      : snapshot
      ? `Before analysis call code_beaver_review_source with requestID=${requestID}. Analyze ONLY its exact captured patch and evidence (${snapshot.changedFiles.length} files); do not substitute current worktree content. ${snapshot.baseRef ? `Base ${snapshot.baseRef}` : "As-is snapshot of the selected files (no baseline; every file appears as fully added)"}; fingerprint ${snapshot.sourceFingerprint}.${snapshot.skippedFiles?.length ? ` Binary or oversized files were not captured and are out of scope: ${snapshot.skippedFiles.join(", ")}.` : ""}`
      : `Clarify the review scope with the user; no scope or base branch is selected by this request. Call code_beaver_review_capture with requestID=${requestID} BEFORE analysis, then read its exact immutable source. Do not invent a base or publish without capture.`,
    "Publish complete structured evidence through code_beaver_review_publish with this requestID and exact sourceFingerprint. Use its compact digest and code-beaver-finding anchors in chat; full reports require explicit detailed opt-in. Findings must refer to captured files. Executable suggestions use the zero-based patches map; never fabricate patches.",
  ].join("\n\n")
}

/** Steering Compliance and Changes Overview as stored with a publication (for the sidebar and report view). */
function reportSections(record: {
  report?: string
  exportDocument?: string
  steering?: { detected?: unknown; status?: unknown; note?: unknown }
  changes?: { file?: unknown; purpose?: unknown }[]
}): Pick<ReviewPublication, "steering" | "changes" | "fullReport" | "exportDocument"> {
  const steering = record.steering
  const status = steering?.status
  return {
    ...(record.report ? { fullReport: record.report } : {}),
    ...(record.exportDocument ? { exportDocument: record.exportDocument } : {}),
    ...(steering && (status === "Pass" || status === "Warn" || status === "Fail")
      ? {
          steering: {
            detected: steering.detected === true,
            status,
            ...(typeof steering.note === "string" && steering.note ? { note: steering.note } : {}),
          },
        }
      : {}),
    ...(record.changes?.length
      ? { changes: record.changes.map((change) => ({ file: String(change.file), purpose: String(change.purpose) })) }
      : {}),
  }
}

/** A no-diff review may cite any real file of the checkout; it must be a plain relative path that exists. */
async function assertExistingCheckoutFile(directory: string, file: string) {
  if (
    !file ||
    /[\x00-\x1f\x7f]/.test(file) ||
    file.includes("\\") ||
    path.isAbsolute(file) ||
    file.split("/").some((part) => !part || part === "." || part === ".." || part.toLowerCase() === ".git")
  )
    throw new Error(`Finding file is not a valid checkout path: ${file}`)
  const stat = await lstat(path.join(directory, file)).catch(() => undefined)
  if (!stat?.isFile()) throw new Error(`Finding refers to a file that does not exist in the checkout: ${file}`)
}

function captureLabel(snapshot: { scope?: { mode: string }; baseRef?: string; changedFiles: string[] }) {
  return snapshot.scope?.mode === "snapshot"
    ? "no-diff review of the current code"
    : `${snapshot.changedFiles.length} files · base ${snapshot.baseRef}`
}

export function createReviewService({ store, source, sessions, agents, refs, resolveReviewer, pluginOptions }: ReviewPorts, now = Date.now) {
  async function capture_(checkout: CheckoutContext, input: { scope: CaptureScope; range?: string; paths?: string[] }) {
    const state = await store.get(checkout)
    const settings = mergeSettings(state.settings, pluginOptions)
    return source.capture({
      directory: checkout.canonicalDirectory,
      scope: input.scope,
      base: settings.base,
      range: input.range,
      paths: input.paths,
    })
  }

  /** The captured source plus per-file `+/−` counts for the launcher. */
  async function preview(checkout: CheckoutContext, input: Omit<ReviewLaunchInput, "actionID">) {
    if (input.scope === "conversation") throw new Error("Conversation-led review chooses its scope before capture")
    const snapshot = await capture_(checkout, { scope: input.scope, range: input.range, paths: input.paths })
    return { ...snapshot, files: fileStats(snapshot.capturedPatch) }
  }

  /**
   * Queues the review for the configured reviewer IN THE USER'S SESSION: switchAgent, then
   * one prompt carrying the request ID and captured snapshot. No child session is created.
   */
  async function start(checkout: CheckoutContext, input: ReviewLaunchInput) {
    if (input.name !== undefined && (!input.name.trim() || input.name.trim().length > 200))
      throw new Error("Review name must contain 1–200 characters")
    return checkoutOperation(checkout.checkoutId, async () => {
      const state = await store.get(checkout)
      const settings = mergeSettings(state.settings, pluginOptions)
      const id = `review-request-${hash([input.sessionID, input.actionID])}`
      const cached = state.reviewRequests.find((request) => request.id === id)
      if (cached) return cached
      const pending = state.reviewRequests.find(
        (request) => request.sessionId === input.sessionID && active.includes(request.status),
      )
      if (pending) return pending
      const available = await agents.list()
      const reviewerId = resolveReviewer ? resolveReviewer(available, settings) : settings.reviewerId
      if (
        !reviewerId ||
        !available.some(
          (agent) => agent.id === reviewerId && !agent.hidden && ["primary", "all"].includes(agent.mode ?? ""),
        )
      )
        throw new Error("Configured review agent is unavailable")
      const snapshot =
        input.scope === "conversation"
          ? undefined
          : await capture_(checkout, { scope: input.scope, range: input.range, paths: input.paths })
      if (input.expectedFingerprint && snapshot?.sourceFingerprint !== input.expectedFingerprint)
        throw new Error("Review source changed after preview; preview and confirm again")
      const request: ReviewRequest = {
        ...(input.name?.trim() ? { name: input.name.trim() } : {}),
        ...(input.instructions?.trim() ? { focus: input.instructions.trim() } : {}),
        id,
        sessionId: input.sessionID,
        scope: input.scope,
        ...(input.range ? { range: input.range } : {}),
        ...(snapshot ? { snapshot } : {}),
        createdAt: now(),
        status: "uncertain",
        message: "Review admission is uncertain; inspect the conversation before retrying. No automatic relaunch.",
      }
      // Persist before either side effect: a replay must not switch agents or queue a second turn.
      await store.reserveReviewRequest(checkout, request)
      try {
        await sessions.switchAgent({ sessionID: input.sessionID, agent: reviewerId })
        await sessions.prompt({
          sessionID: input.sessionID,
          id: `msg_review_${id.slice(-24)}`,
          delivery: "queue",
          text: reviewPrompt({ requestID: id, scope: input.scope, instructions: input.instructions, snapshot }),
          metadata: { codeBeaverReview: { requestID: id } },
        })
        await store.updateReviewRequest(checkout, id, (saved) => {
          if (saved.status === "uncertain") {
            saved.status = "queued"
            saved.message = `Queued for ${reviewerId} in this session${snapshot ? ` · ${captureLabel(snapshot)}` : " · scope chosen in the conversation"}`
          }
        })
      } catch (cause) {
        await store.updateReviewRequest(checkout, id, (saved) => {
          if (saved.status === "uncertain")
            saved.message = `Admission uncertain: ${cause instanceof Error ? cause.message : String(cause)}. Inspect the conversation, then cancel this request before retrying.`
        })
      }
      return (await store.get(checkout)).reviewRequests.find((request) => request.id === id)!
    })
  }

  async function ownedRequest(checkout: CheckoutContext, requestID: string, sessionID: string) {
    const request = (await store.get(checkout)).reviewRequests.find((request) => request.id === requestID)
    if (!request || request.sessionId !== sessionID)
      throw new Error("Review request belongs to another session or has expired")
    return request
  }

  async function readSource(checkout: CheckoutContext, requestID: string, sessionID: string) {
    const request = await ownedRequest(checkout, requestID, sessionID)
    if (!request.snapshot || ![...active, "completed"].includes(request.status))
      throw new Error("Captured review source expired, cancelled, or unavailable")
    return { requestID, ...request.snapshot }
  }

  /**
   * Freezes a review scope before analysis. With `requestID`, fills that conversation-led
   * request. Without it (a review asked for in chat), reserves a request for the calling
   * session and returns its `requestID` and `sourceFingerprint`.
   */
  async function capture(
    checkout: CheckoutContext,
    sessionID: string,
    input: { requestID?: string; scope: CaptureScope; range?: string; paths?: string[] },
  ) {
    if (input.requestID) {
      const request = await ownedRequest(checkout, input.requestID, sessionID)
      if (!active.includes(request.status) || request.scope !== "conversation")
        throw new Error("Only an active conversation-led request may choose its capture scope")
      if (request.snapshot) return readSource(checkout, request.id, sessionID)
      const snapshot = await capture_(checkout, input)
      await store.updateReviewRequest(checkout, request.id, (saved) => {
        if (!active.includes(saved.status)) throw new Error("Review was cancelled before capture")
        saved.snapshot ??= snapshot
      })
      return readSource(checkout, request.id, sessionID)
    }
    const snapshot = await capture_(checkout, input)
    const requestID = await checkoutOperation(checkout.checkoutId, async () => {
      const pending = (await store.get(checkout)).reviewRequests.find(
        (request) => request.sessionId === sessionID && active.includes(request.status),
      )
      // The session's open conversation-led request (a conversation-scoped request) takes this scope.
      if (pending && pending.scope === "conversation" && !pending.snapshot) {
        await store.updateReviewRequest(checkout, pending.id, (saved) => {
          saved.snapshot ??= snapshot
          saved.status = "running"
          saved.message = `Captured in the conversation · ${captureLabel(snapshot)}`
        })
        return pending.id
      }
      // Repeating the same capture is idempotent.
      if (pending?.snapshot?.sourceFingerprint === snapshot.sourceFingerprint) return pending.id
      // Only one request per session is active. Nothing runs it but this conversation,
      // so a newer capture supersedes it and its late publication is refused.
      if (pending)
        await store.updateReviewRequest(checkout, pending.id, (saved) => {
          if (active.includes(saved.status)) {
            saved.status = "cancelled"
            saved.message = "Superseded by a newer capture in this conversation; no automatic relaunch."
          }
        })
      const id = `review-request-${hash([sessionID, "chat-capture", snapshot.sourceFingerprint, now()])}`
      await store.reserveReviewRequest(checkout, {
        id,
        sessionId: sessionID,
        scope: input.scope,
        ...(input.range ? { range: input.range } : {}),
        snapshot,
        createdAt: now(),
        status: "uncertain",
        message: "Reserved by a capture in the conversation",
      })
      await store.updateReviewRequest(checkout, id, (saved) => {
        saved.status = "running"
        saved.message = `Captured in the conversation · ${captureLabel(snapshot)}`
      })
      return id
    })
    return readSource(checkout, requestID, sessionID)
  }

  function normalize(report: Record<string, any>, scope: Record<string, unknown>) {
    const created = createReviewRecord({ ...report, scope })
    if (!created.ok || !("record" in created))
      throw new Error(("errors" in created ? (created.errors ?? []) : ["Review normalization failed"]).join("; "))
    return created.record
  }

  function drafts(report: Record<string, any>, reviewId: string, patches: Record<string, string>, at: number) {
    return report.findings.map(
      (finding: Record<string, unknown>, index: number) =>
        ({
          file: finding.file,
          line: finding.line,
          severity: finding.severity,
          title: finding.title,
          type: finding.type ?? "unspecified",
          context: finding.context,
          problem: finding.problem,
          violation: finding.violation,
          proposedFix: finding.fix_suggestion,
          ...(finding.risks ? { risks: finding.risks } : {}),
          ...(patches[String(index)]
            ? { patch: { diff: patches[String(index)], sourceReviewId: reviewId, createdAt: at } }
            : {}),
        }) as ReviewFindingDraft,
    )
  }

  /**
   * Records a complete review bound to its request and exact source fingerprint.
   * The returned Markdown carries one `code-beaver-finding` anchor per finding.
   */
  async function publish(
    checkout: CheckoutContext,
    sessionID: string,
    input: {
      kind?: "review"
      requestID?: string
      sourceFingerprint?: string
      report: Record<string, any>
      patches?: Record<string, string>
      presentation?: "digest" | "detailed"
      expectedCheckoutId?: string
      expectedEpoch?: number
    },
  ) {
    let publication: ReviewPublication
    let record: Record<string, any>
    if ((input.kind !== undefined && input.kind !== "review") || input.report.scope?.mode === "no-diff")
      throw new Error("Code Beaver accepts captured reviews only; establish the scope and capture source first")
    if (!input.requestID || !input.sourceFingerprint)
      throw new Error(
        "A captured review needs requestID and sourceFingerprint; call code_beaver_review_capture before analysis",
      )
    const request = await ownedRequest(checkout, input.requestID, sessionID)
    const snapshot = request.snapshot
    if (!snapshot || snapshot.sourceFingerprint !== input.sourceFingerprint)
      throw new Error("Publication does not reference the exact captured source")
    record = normalize(input.report, {
      mode:
        snapshot.scope.mode === "committed-vs-base"
          ? "branch"
          : snapshot.scope.mode === "range"
            ? "commit"
            : "working-tree",
      ...(snapshot.baseRef ? { range: snapshot.baseRef } : {}),
      label: `Captured ${snapshot.scope.mode}; fingerprint ${snapshot.sourceFingerprint}`,
      ...("paths" in snapshot.scope && snapshot.scope.paths ? { paths: snapshot.scope.paths } : {}),
    })
    const id = `review-${hash([request.id, input.report, input.patches ?? {}]).slice(0, 32)}`
    const current = await store.get(checkout)
    const settings = mergeSettings(current.settings, pluginOptions)
    const existing = current.reviews.find((review) => review.id === id)
    // A name the user chose wins; otherwise a unique two-to-three word identifier that never
    // reflects scope or base. A replayed publication keeps the name it already has.
    const name =
      existing?.name ??
      (request.name?.trim() ||
        generateReviewName(
          id,
          current.reviews.map((review) => review.name ?? ""),
        ))
    publication = {
      id,
      kind: "review",
      sourceRequestId: request.id,
      checkoutId: checkout.checkoutId,
      sourceSessionId: request.sessionId,
      scope: snapshot.scope,
      baseRef: snapshot.baseRef,
      headRef: snapshot.headRef,
      sourceFingerprint: snapshot.sourceFingerprint,
      capturedPatch: snapshot.capturedPatch,
      changedFiles: snapshot.changedFiles,
      createdAt: snapshot.capturedAt,
      expiresAt:
        existing?.expiresAt ??
        deadline(snapshot.capturedAt, settings.findingRetentionDays ?? DEFAULT_FINDING_RETENTION_DAYS),
      dissolveAt:
        existing?.dissolveAt ??
        deadline(snapshot.capturedAt, settings.reviewDissolveDays ?? DEFAULT_REVIEW_DISSOLVE_DAYS),
      name,
      ...(request.focus ? { focus: request.focus } : {}),
      summary: { statement: input.report.summary },
      ...(record.testingAdvice?.length ? { testingAdvice: [...record.testingAdvice] } : {}),
      ...reportSections(record),
      findings: drafts(input.report, id, input.patches ?? {}, snapshot.capturedAt),
    }
    if (snapshot.scope.mode === "snapshot")
      for (const finding of publication.findings) await assertExistingCheckoutFile(checkout.canonicalDirectory, finding.file)
    const result = await store.appendReview(checkout, publication)
    return {
      ids: result.ids,
      reviewId: publication.id,
      kind: publication.kind,
      sourceSessionId: publication.sourceSessionId,
      report: renderReviewPresentation(
        record,
        result.ids,
        input.presentation,
        `${checkout.checkoutId}:${result.state.epoch ?? 0}`,
        checkout.canonicalDirectory,
        { id: publication.id, name },
      ) as string,
    }
  }

  /**
   * Marks the request cancelled so a late publication is refused. It never interrupts the
   * session: the review runs in the user's own conversation, which may hold unrelated work;
   * the user stops a running turn with the host's own interrupt.
   */
  async function cancel(checkout: CheckoutContext, actorSessionID: string, requestID: string, confirmed: boolean) {
    if (confirmed !== true) throw new Error("Explicit review cancellation confirmation is required")
    return checkoutOperation(checkout.checkoutId, async () => {
      const request = (await store.get(checkout)).reviewRequests.find((request) => request.id === requestID)
      if (!request || request.sessionId !== actorSessionID)
        throw new Error("Review request expired or belongs to another session")
      if (!active.includes(request.status)) return { cancelled: request.status === "cancelled" }
      const state = await store.updateReviewRequest(checkout, requestID, (saved) => {
        if (active.includes(saved.status)) {
          saved.status = "cancelled"
          saved.message = `Review cancelled by the user from ${actorSessionID}; a late publication is refused. No automatic relaunch.`
        }
      })
      return { cancelled: state.reviewRequests.find((request) => request.id === requestID)?.status === "cancelled" }
    })
  }

  /**
   * The session's turn ended without a publication (the user interrupted it, or it failed):
   * nothing is running the review any more, so every active request of the session made up
   * to `endedAt` leaves the active state and the sidebar is free again. A late publication
   * is refused. A request made after `endedAt` belongs to a newer turn and is left alone.
   */
  async function endActive(checkout: CheckoutContext, sessionID: string, endedAt: number, reason: string) {
    return checkoutOperation(checkout.checkoutId, async () => {
      const state = await store.get(checkout)
      const ended: string[] = []
      for (const request of state.reviewRequests) {
        if (request.sessionId !== sessionID || !active.includes(request.status) || request.createdAt > endedAt) continue
        await store.updateReviewRequest(checkout, request.id, (saved) => {
          if (!active.includes(saved.status)) return
          saved.status = "cancelled"
          saved.message = `Review ${reason} in the conversation; a late publication is refused. No automatic relaunch.`
          ended.push(saved.id)
        })
      }
      return ended
    })
  }

  async function gitRefs(checkout: CheckoutContext) {
    return { refs: await refs.list(checkout.canonicalDirectory) }
  }

  async function manage(
    checkout: CheckoutContext,
    input: { reviewId: string; expectedRevision: number; name?: string; dissolve?: boolean },
  ) {
    if (input.name !== undefined && (!input.name.trim() || input.name.trim().length > 200))
      throw new Error("Review name must contain 1–200 characters")
    return store.mutate(checkout, undefined, (state) => {
      const review = state.reviews.find((item) => item.id === input.reviewId)
      if (
        !review ||
        review.scope.mode === "no-diff" ||
        review.kind === "audit" ||
        review.sourceFingerprint === "no-captured-diff"
      )
        throw new Error("Review expired or unavailable")
      if (input.dissolve) {
        if (review.dissolvedAt !== undefined) return review
        if (state.revision !== input.expectedRevision) throw new Error("Review changed; refresh and try again")
        if (review.dissolvedAt === undefined) review.dissolvedAt = now()
      } else {
        if (state.revision !== input.expectedRevision) throw new Error("Review changed; refresh and try again")
        if (!reviewAvailable(review, now())) throw new Error("Review is dissolved")
        if (input.name === undefined) throw new Error("A review name is required")
        review.name = input.name.trim()
      }
      return review
    })
  }

  return {
    preview,
    start,
    readSource,
    capture,
    publish,
    cancel,
    endActive,
    gitRefs,
    manage,
    defaultBase: source.defaultBase,
  }
}
