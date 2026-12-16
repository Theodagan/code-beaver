import { createHash } from "node:crypto"
import {
  ACTIVE_JOBS,
  assertNoWriter,
  CHECKOUT_STORE_PREFIX,
  checkoutOperation,
  capturedReviews,
  retentionMs,
  type CheckoutContext,
  type CheckoutResolver,
  type ReviewStore,
} from "../../findings/api.ts"
import type { OwnedArtifacts } from "../../presentations/api.ts"
import type { ChatSession } from "../../reviews/api.ts"
import type { LegacyStorage } from "../ports/legacy-storage.ts"
import { retained, type CheckoutState } from "../../findings/api.ts"

export interface MaintenancePorts {
  store: ReviewStore
  storage: LegacyStorage
  sessions: ChatSession
  checkouts: CheckoutResolver
  artifacts: OwnedArtifacts
}

export function createMaintenanceService(
  { store, storage, sessions, checkouts, artifacts }: MaintenancePorts,
  now = Date.now,
) {
  async function legacy(checkout: CheckoutContext) {
    const entries: { key: string; value: Record<string, any> }[] = []
    let after: string | undefined
    do {
      const page = await storage.scan({ prefix: "findings-v1:", after, limit: 100 })
      for (const entry of page.entries) {
        const value = entry.value as Record<string, any>
        if (value && typeof value.directory === "string") {
          let canonical: string
          try {
            canonical = (await checkouts.resolve(value.directory)).canonicalDirectory
          } catch {
            canonical = value.directory
          }
          if (canonical === checkout.canonicalDirectory) entries.push({ key: entry.key, value })
        }
      }
      after = page.next
    } while (after)
    return entries
  }

  async function inspectReset(checkout: CheckoutContext) {
    const entries = await legacy(checkout)
    const state = await store.get(checkout)
    const activeLegacy = entries.flatMap((entry) =>
      Object.values(entry.value.assignments ?? {})
        .filter((job: any) => ACTIVE_JOBS.includes(job.status))
        .map((job: any) => ({
          sessionID: entry.key.slice("findings-v1:".length),
          assignmentID: job.id ?? "unknown",
          childSessionId: job.childID ?? null,
          status: job.status,
        })),
    )
    const fingerprint = createHash("sha256").update(JSON.stringify({ entries, state })).digest("hex")
    return {
      token: fingerprint,
      legacySessions: entries.map((entry) => ({
        sessionID: entry.key.slice("findings-v1:".length),
        findings: entry.value.findings?.length ?? 0,
        reviews: Object.keys(entry.value.reviews ?? {}).length,
      })),
      activeLegacy,
      checkoutFindings: state.findings.length,
      checkoutReviews: state.reviews.length,
      blocked:
        activeLegacy.length > 0 ||
        state.patchAttempts.some((job) => ["applying", "uncertain"].includes(job.status)) ||
        state.reviewRequests.some((request) => ["queued", "running", "uncertain"].includes(request.status)),
      deletionScope:
        "Only this checkout's Code Beaver legacy session ledgers, their presentation records, replacement checkout data, and marked temporary artifacts. Never source, exported reports, deferred documents, conversation history, or independent Plannotator history.",
    }
  }

  async function assertLegacySettled(checkout: CheckoutContext) {
    if ((await inspectReset(checkout)).activeLegacy.length)
      throw new Error(
        "Legacy Code Beaver still owns an active or uncertain writer. Inspect/stop it before replacement writes.",
      )
  }

  async function cleanupArtifacts(checkout: CheckoutContext, all = false) {
    const state = await store.get(checkout)
    for (const artifact of state.artifacts.filter((artifact) => all || artifact.expiresAt <= now())) {
      await artifacts.remove(artifact.root, checkout.checkoutId, artifact.requestId)
      await store.mutate(checkout, undefined, (current) => {
        current.artifacts = current.artifacts.filter((item) => item.root !== artifact.root)
      })
    }
  }

  async function purge(checkout: CheckoutContext, confirmed: boolean) {
    if (confirmed !== true) throw new Error("Explicit destructive purge confirmation is required")
    return checkoutOperation(checkout.checkoutId, async () => {
      const state = await store.get(checkout)
      assertNoWriter(state)
      if (state.reviewRequests.some((request) => ["queued", "running", "uncertain"].includes(request.status)))
        throw new Error("Cancel active review requests before purging their records")
      await cleanupArtifacts(checkout, true)
      await store.purge(checkout, true)
      return { purged: true }
    })
  }

  async function reset(checkout: CheckoutContext, input: { token: string; confirmedLegacyReset: true }) {
    if (input.confirmedLegacyReset !== true) throw new Error("Separate legacy reset confirmation is required")
    return checkoutOperation(checkout.checkoutId, async () => {
      const preview = await inspectReset(checkout)
      if (preview.token !== input.token)
        throw new Error("Reset inventory changed; inspect and confirm a fresh inventory")
      if (preview.blocked) throw new Error("Settle active or uncertain writers before reset")
      await cleanupArtifacts(checkout, true)
      for (const entry of await legacy(checkout)) {
        const sessionID = entry.key.slice("findings-v1:".length)
        await storage.remove(`presentation:${sessionID}`)
        await storage.remove(entry.key)
      }
      await store.purge(checkout, true)
      return { reset: true, removedLegacySessions: preview.legacySessions.length }
    })
  }

  async function stopLegacy(checkout: CheckoutContext, sessionID: string, assignmentID: string, confirmed: true) {
    if (confirmed !== true) throw new Error("Explicit stop confirmation is required")
    return checkoutOperation(checkout.checkoutId, async () => {
      const entry = (await legacy(checkout)).find((entry) => entry.key === `findings-v1:${sessionID}`)
      const job = entry?.value.assignments?.[assignmentID]
      if (!entry || !job || !ACTIVE_JOBS.includes(job.status)) throw new Error("Legacy assignment unavailable")
      const child = await sessions.get({ sessionID: job.childID })
      if (
        child.parentID !== sessionID ||
        !child.location?.directory ||
        (await checkouts.resolve(child.location.directory)).checkoutId !== checkout.checkoutId
      )
        throw new Error("Legacy child ownership mismatch")
      await sessions.interrupt({ sessionID: job.childID, resume: false })
      await sessions.wait({ sessionID: job.childID })
      job.status = "cancelled"
      job.updatedAt = now()
      await storage.set(entry.key, entry.value)
      return { stopped: true }
    })
  }

  async function sweepNamespaces(checkout: CheckoutContext) {
    const states: CheckoutState[] = []
    let after: string | undefined
    do {
      const page = await storage.scan({ prefix: CHECKOUT_STORE_PREFIX, after, limit: 100 })
      for (const entry of page.entries) {
        const raw = entry.value as CheckoutState | undefined
        if (
          !raw ||
          raw.schema !== "code-beaver.checkout/v2" ||
          raw.canonicalDirectory !== checkout.canonicalDirectory ||
          !raw.scopeRef
        )
          continue
        const identity = createHash("sha256").update(`${raw.canonicalDirectory}\0${raw.scopeRef}`).digest("hex")
        if (raw.checkoutId !== identity || entry.key !== `${CHECKOUT_STORE_PREFIX}${identity}`) continue
        const scoped = { canonicalDirectory: raw.canonicalDirectory, checkoutId: identity, scopeRef: raw.scopeRef }
        states.push(
          await store.expire(scoped, (artifact) => artifacts.remove(artifact.root, identity, artifact.requestId)),
        )
      }
      after = page.next
    } while (after)
    return states
  }

  function startSweeper(checkout: CheckoutContext, changed: () => Promise<unknown>, reconcile: () => Promise<void>) {
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const sweep = async () => {
      if (stopped) return
      try {
        const states = await sweepNamespaces(checkout)
        await reconcile()
        await changed()
        const deadlines = states
          .flatMap((state) =>
            ((retention) => [
              ...state.reviews.map((review) => review.expiresAt),
              ...state.reviews.flatMap((review) =>
                review.dissolvedAt === undefined && review.dissolveAt !== undefined ? [review.dissolveAt] : [],
              ),
              ...state.reviewRequests.flatMap((request) => [
                request.createdAt + retention,
                ...(request.snapshot ? [request.snapshot.capturedAt + retention] : []),
              ]),
              ...state.findings.flatMap((finding) => [
                ...finding.history.map((entry) => entry.at + retention),
                ...(finding.directive ? [finding.directive.updatedAt + retention] : []),
                ...(finding.patch ? [finding.patch.createdAt + retention] : []),
                ...(finding.deferred ? [finding.deferred.createdAt + retention] : []),
              ]),
              ...state.reviews.flatMap((review) =>
                review.findings.flatMap((finding) => [
                  ...finding.history.map((entry) => entry.at + retention),
                  ...(finding.directive ? [finding.directive.updatedAt + retention] : []),
                  ...(finding.patch ? [finding.patch.createdAt + retention] : []),
                  ...(finding.deferred ? [finding.deferred.createdAt + retention] : []),
                ]),
              ),
              ...state.dispatches.map((record) => record.at + retention),
              ...state.deferredRequests.map((request) => request.createdAt + retention),
              ...state.patchAttempts.map((attempt) => attempt.createdAt + retention),
              ...state.artifacts.map((artifact) => artifact.expiresAt),
            ])(retentionMs(state.settings)),
          )
          .filter((deadline) => deadline > now())
        if (!stopped)
          timer = setTimeout(
            () => {
              void sweep()
            },
            Math.max(1, Math.min(60_000, ...deadlines.map((deadline) => deadline - now()))),
          )
      } catch (cause) {
        try {
          await store.mutate(checkout, undefined, (current) => {
            current.maintenanceError = {
              message: (cause instanceof Error ? cause.message : String(cause)).slice(0, 500),
              at: now(),
            }
          })
          await changed()
        } catch {
          /* A storage outage is also surfaced by authoritative state reads. */
        }
        if (!stopped)
          timer = setTimeout(() => {
            void sweep()
          }, 30_000)
      }
      timer?.unref?.()
    }
    void sweep()
    return () => {
      stopped = true
      if (timer) clearTimeout(timer)
    }
  }

  async function previousSession(checkout: CheckoutContext, sessionID: string) {
    const legacyId = createHash("sha256").update(`${checkout.canonicalDirectory}\0${sessionID}`).digest("hex")
    const raw = (await storage.get(`${CHECKOUT_STORE_PREFIX}${legacyId}`)) as CheckoutState | undefined
    if (!raw || raw.schema !== "code-beaver.checkout/v2" || raw.canonicalDirectory !== checkout.canonicalDirectory)
      return { readOnly: true, reviews: [], settings: undefined }
    // Prune a clone only: legacy bytes stay untouched, including on viewing/export.
    const snapshot = retained(structuredClone(raw), now())
    return {
      readOnly: true,
      reviews: capturedReviews(snapshot.reviews),
      settings: snapshot.settings,
      note: "Former session results; no branch assigned. View/export only. Settings may be explicitly applied; conflicting sessions are never merged automatically.",
    }
  }
  return { inspectReset, reset, purge, stopLegacy, assertLegacySettled, startSweeper, sweepNamespaces, previousSession }
}
