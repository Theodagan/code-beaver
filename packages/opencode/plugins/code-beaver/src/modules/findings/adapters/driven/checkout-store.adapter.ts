import type {
  ReviewPublication,
  ReviewRequest,
  ReviewSnapshot,
  ReviewFinding,
  Severity,
} from "../../../../contracts/review"
import {
  CHECKOUT_STORE_PREFIX,
  MAX_RETENTION_MS,
  initialState,
  dissolveEmptyReviews,
  migrate,
  retained,
  type CheckoutContext,
  type CheckoutState,
} from "../../domain/checkout-state.ts"
import { findingIdentity, recordOccurrence, validateFinding } from "../../domain/review-state.ts"
import {
  deadline,
  DEFAULT_FINDING_RETENTION_DAYS,
  DEFAULT_REVIEW_DISSOLVE_DAYS,
} from "../../../../contracts/review-policy.ts"
import type { ReviewStore } from "../../ports/review-store.ts"
import { checkoutContext } from "./checkout-resolver.adapter.ts"

// Re-exported for existing callers of this adapter; the domain owns them.
export { CHECKOUT_STORE_PREFIX, MAX_RETENTION_MS, type CheckoutContext, type CheckoutState }

export interface JsonStorage {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  remove(key: string): Promise<void>
}

const registry = globalThis as unknown as Record<symbol, unknown>
const locks = (registry[Symbol.for("code-beaver.v2.storage-locks")] ??= new Map<string, Promise<unknown>>()) as Map<
  string,
  Promise<unknown>
>

function keyFor(checkoutId: string): string {
  return `${CHECKOUT_STORE_PREFIX}${checkoutId}`
}

function serialize<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve()
  const current = previous.catch(() => undefined).then(work)
  locks.set(key, current)
  return current.finally(() => {
    if (locks.get(key) === current) locks.delete(key)
  })
}

export function createCheckoutStore(storage: JsonStorage, now: () => number = Date.now): ReviewStore {
  async function load(checkout: CheckoutContext): Promise<CheckoutState> {
    const key = keyFor(checkout.checkoutId)
    const saved = await storage.get(key)
    if (
      saved !== undefined &&
      (saved === null ||
        typeof saved !== "object" ||
        !("schema" in saved) ||
        saved.schema !== "code-beaver.checkout/v2")
    ) {
      throw new Error("Unsupported Code Beaver checkout data; refusing to overwrite it")
    }
    const state = structuredClone((saved as CheckoutState | undefined) ?? initialState(checkout))
    state.epoch ??= 0
    if (!Number.isSafeInteger(state.epoch) || state.epoch < 0)
      throw new Error("Invalid checkout reset epoch; refusing to overwrite it")
    state.reviewRequests ??= []
    state.reviews ??= []
    state.findings ??= []
    state.dispatches ??= []
    state.settings ??= {}
    state.patchAttempts ??= []
    state.browserReviews ??= []
    state.deferredRequests ??= []
    state.artifacts ??= []
    if (state.canonicalDirectory !== checkout.canonicalDirectory || state.checkoutId !== checkout.checkoutId) {
      throw new Error("Checkout identity mismatch; refusing to expose or mutate its findings")
    }
    const migrated = migrate(state)
    const before = JSON.stringify(state)
    retained(state, now())
    if (saved && (migrated || before !== JSON.stringify(state))) {
      state.revision += 1
      await storage.set(key, state)
    }
    return state
  }

  return {
    async expire(checkout, remove) {
      return serialize(keyFor(checkout.checkoutId), async () => {
        const state = await load(checkout)
        const before = JSON.stringify(state)
        try {
          for (const artifact of [...state.artifacts]) {
            if (artifact.expiresAt > now()) continue
            await remove(artifact)
            state.artifacts = state.artifacts.filter((item) => item.root !== artifact.root)
          }
          delete state.maintenanceError
        } catch (cause) {
          state.maintenanceError = {
            message: String(cause instanceof Error ? cause.message : cause).slice(0, 500),
            at: now(),
          }
        }
        if (before !== JSON.stringify(state)) {
          state.revision += 1
          await storage.set(keyFor(checkout.checkoutId), state)
        }
        return state
      })
    },
    get(checkout: CheckoutContext) {
      return serialize(keyFor(checkout.checkoutId), async () => {
        const state = await load(checkout)
        if (checkout.expectedEpoch !== undefined && checkout.expectedEpoch !== (state.epoch ?? 0))
          throw new Error("Checkout was reset; refresh before continuing")
        return state
      })
    },

    async mutate<T>(
      checkout: CheckoutContext,
      expectedRevision: number | undefined,
      update: (state: CheckoutState) => T | Promise<T>,
    ): Promise<{ state: CheckoutState; result: T }> {
      return serialize(keyFor(checkout.checkoutId), async () => {
        if (
          checkout.scopeRef &&
          (await checkoutContext(checkout.canonicalDirectory)).checkoutId !== checkout.checkoutId
        )
          throw new Error("Branch changed; refresh before writing")
        const state = await load(checkout)
        if (checkout.expectedEpoch !== undefined && checkout.expectedEpoch !== (state.epoch ?? 0))
          throw new Error("Checkout was reset; refresh before continuing")
        if (expectedRevision !== undefined && expectedRevision !== state.revision) {
          throw new Error("Findings changed; refresh and try again.")
        }
        const before = JSON.stringify(state)
        const result = await update(state)
        dissolveEmptyReviews(state, now())
        if (
          checkout.scopeRef &&
          (await checkoutContext(checkout.canonicalDirectory)).checkoutId !== checkout.checkoutId
        )
          throw new Error("Branch changed during operation; result rejected")
        if (before !== JSON.stringify(state)) {
          state.revision += 1
          await storage.set(keyFor(checkout.checkoutId), state)
        }
        return { state, result }
      })
    },

    async purge(checkout: CheckoutContext, confirmed: boolean): Promise<void> {
      if (!confirmed) throw new Error("Explicit purge confirmation is required")
      await serialize(keyFor(checkout.checkoutId), async () => {
        const state = await load(checkout)
        if (checkout.expectedEpoch !== undefined && checkout.expectedEpoch !== (state.epoch ?? 0))
          throw new Error("Checkout was reset; refresh before continuing")
        if (
          state.patchAttempts.some((attempt) => ["applying", "uncertain"].includes(attempt.status)) ||
          state.reviewRequests.some((request) => ["queued", "running", "uncertain"].includes(request.status))
        )
          throw new Error("Cancel or settle active review requests and patch attempts before purging checkout data")
        // One atomic replacement removes retained payloads AND advances identity.
        // Deleting first would lose the reset signal if a later write failed.
        const epoch = (state.epoch ?? 0) + 1
        if (!Number.isSafeInteger(epoch)) throw new Error("Checkout reset epoch exhausted")
        if (
          checkout.scopeRef &&
          (await checkoutContext(checkout.canonicalDirectory)).checkoutId !== checkout.checkoutId
        )
          throw new Error("Branch changed; refresh before purging")
        await storage.set(keyFor(checkout.checkoutId), { ...initialState(checkout), epoch })
      })
    },

    async appendReview(
      checkout: CheckoutContext,
      publication: ReviewPublication,
    ): Promise<{ state: CheckoutState; ids: string[] }> {
      if (
        (publication.kind !== undefined && publication.kind !== "review") ||
        publication.sourceFingerprint === "no-captured-diff" ||
        !publication.sourceFingerprint ||
        !["working-tree", "branch", "commit", "all-vs-base", "uncommitted", "committed-vs-base", "range", "snapshot"].includes(
          publication.scope.mode,
        )
      )
        throw new Error("Only captured review publications are supported")
      if (publication.checkoutId !== checkout.checkoutId) throw new Error("Review belongs to another checkout")
      if (publication.createdAt > now() || publication.expiresAt <= now()) {
        throw new Error("Review creation time is in the future or its source has expired")
      }
      for (const finding of publication.findings) {
        const errors = validateFinding(finding)
        if (errors.length) throw new Error(errors.join("; "))
        if (finding.patch && finding.patch.sourceReviewId !== publication.id)
          throw new Error("Patch belongs to a different review")
      }
      return this.mutate(checkout, undefined, (state) => {
        if (publication.expectedEpoch !== undefined && publication.expectedEpoch !== (state.epoch ?? 0))
          throw new Error("Checkout was reset before publication")
        const existing = state.reviews.find((item) => item.id === publication.id)
        if (existing) {
          if (existing.sourceFingerprint !== publication.sourceFingerprint)
            throw new Error("Review identity already belongs to another snapshot")
          return existing.summary.findingIds
        }
        // Retention and dissolution were fixed when the review was captured; a settings change
        // mid-run must not invalidate the finished analysis.
        const dissolveAt =
          publication.dissolveAt ??
          deadline(publication.createdAt, state.settings.reviewDissolveDays ?? DEFAULT_REVIEW_DISSOLVE_DAYS)
        if (publication.dissolvedAt !== undefined) throw new Error("A new review cannot already be dissolved")
        if (publication.sourceRequestId) {
          const request = state.reviewRequests.find(
            (item) => item.id === publication.sourceRequestId && item.sessionId === publication.sourceSessionId,
          )
          if (!request?.snapshot || !["queued", "running", "uncertain"].includes(request.status))
            throw new Error("Review request is expired, cancelled, completed, or owned by another session")
          if (
            request.snapshot.sourceFingerprint !== publication.sourceFingerprint ||
            request.snapshot.capturedPatch !== publication.capturedPatch ||
            request.snapshot.capturedAt !== publication.createdAt ||
            JSON.stringify(request.snapshot.scope) !== JSON.stringify(publication.scope)
          ) {
            throw new Error("Publication does not match the captured source")
          }
          if (
            request.snapshot.scope.mode !== "snapshot" &&
            publication.findings.some((finding) => !request.snapshot!.changedFiles.includes(finding.file))
          ) {
            throw new Error("Finding is outside the captured file selection")
          }
        }
        const ids: string[] = []
        const capturedFindings: ReviewFinding[] = []
        const identities = new Set<string>()
        for (const incoming of publication.findings) {
          const identity = findingIdentity(incoming)
          if (identities.has(identity)) throw new Error("Duplicate finding identity in publication")
          identities.add(identity)
          let current = state.findings.find((finding) => findingIdentity(finding) === identity)
          if (!current) {
            current = {
              ...structuredClone(incoming),
              id: `CB-${String(state.nextFindingNumber++).padStart(4, "0")}`,
              state: "open",
              fixChoice: "recommended",
              version: 1,
              createdAt: publication.createdAt,
              history: [{ state: "open", actor: "review", reason: "Reported", at: publication.createdAt }],
              occurrences: [],
            }
            state.findings.push(current)
          }
          const latestAt = Math.max(current.createdAt, ...current.occurrences.map((occurrence) => occurrence.at))
          recordOccurrence(current, {
            reviewId: publication.id,
            sessionId: publication.sourceSessionId,
            at: publication.createdAt,
            sourceFingerprint: publication.sourceFingerprint,
          })
          if (publication.createdAt > latestAt) {
            current.file = incoming.file
            current.line = incoming.line
            current.severity = incoming.severity
            current.title = incoming.title
            current.type = incoming.type
            current.context = incoming.context
            current.problem = incoming.problem
            current.violation = incoming.violation
            current.proposedFix = incoming.proposedFix
            if (incoming.risks) current.risks = [...incoming.risks]
            else delete current.risks
            if (incoming.patch) current.patch = structuredClone(incoming.patch)
            else delete current.patch
            current.version += 1
          }
          ids.push(current.id)
          // A snapshot describes this publication, not the latest aggregate.
          // In particular, late publication must not borrow newer evidence,
          // current user steering, or another review's executable suggestion.
          capturedFindings.push({
            ...structuredClone(incoming),
            id: current.id,
            state: "open",
            fixChoice: "recommended",
            version: 1,
            createdAt: publication.createdAt,
            history: [{ state: "open", actor: "review", reason: "Reported", at: publication.createdAt }],
            occurrences: [
              {
                reviewId: publication.id,
                sessionId: publication.sourceSessionId,
                at: publication.createdAt,
                sourceFingerprint: publication.sourceFingerprint,
              },
            ],
          })
        }
        const counts: Record<Severity, number> = { High: 0, Medium: 0, Low: 0 }
        for (const finding of capturedFindings) counts[finding.severity] += 1
        const snapshot: ReviewSnapshot = {
          ...publication,
          dissolveAt,
          summary: { ...publication.summary, counts, findingIds: ids },
          findings: capturedFindings,
        }
        state.reviews.push(snapshot)
        const request = state.reviewRequests.find(
          (item) =>
            item.id === publication.sourceRequestId &&
            item.sessionId === publication.sourceSessionId &&
            ["queued", "running", "uncertain"].includes(item.status),
        )
        if (request) {
          request.status = "completed"
          request.message = `Review completed (${ids.length} finding${ids.length === 1 ? "" : "s"}).`
        }
        return ids
      }).then(({ state, result }) => ({ state, ids: result }))
    },

    async reserveReviewRequest(
      checkout: CheckoutContext,
      request: ReviewRequest,
    ): Promise<{ state: CheckoutState; request: ReviewRequest; created: boolean }> {
      if (request.status !== "uncertain")
        throw new Error("Review requests must be reserved in an uncertain state before launch")
      return this.mutate(checkout, undefined, (state) => {
        const existing = state.reviewRequests.find((item) => item.id === request.id)
        if (existing) return { request: existing, created: false }
        const pending = state.reviewRequests
          .filter(
            (item) => item.sessionId === request.sessionId && ["queued", "running", "uncertain"].includes(item.status),
          )
          .sort((left, right) => right.createdAt - left.createdAt)[0]
        if (pending) return { request: pending, created: false }
        state.reviewRequests.push(structuredClone(request))
        return { request, created: true }
      }).then(({ state, result }) => ({ state, ...result }))
    },

    async updateReviewRequest(
      checkout: CheckoutContext,
      requestId: string,
      update: (request: ReviewRequest) => void,
    ): Promise<CheckoutState> {
      return this.mutate(checkout, undefined, (state) => {
        const request = state.reviewRequests.find((item) => item.id === requestId)
        if (!request) throw new Error("Review request receipt expired or unavailable")
        update(request)
      }).then(({ state }) => state)
    },
  }
}
