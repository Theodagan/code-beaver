import { describe, expect, test } from "bun:test"
import type { ReviewPublication } from "../src/contracts/review"
import type { JsonStorage } from "../src/modules/findings/adapters/driven/checkout-store.adapter"
import {
  CHECKOUT_STORE_PREFIX,
  createCheckoutStore,
  MAX_RETENTION_MS,
} from "../src/modules/findings/adapters/driven/checkout-store.adapter"

class MemoryStorage implements JsonStorage {
  values = new Map<string, unknown>()
  async get(key: string) {
    return this.values.get(key)
  }
  async set(key: string, value: unknown) {
    this.values.set(key, structuredClone(value))
  }
  async remove(key: string) {
    this.values.delete(key)
  }
}

const checkout = { checkoutId: "checkout-a", canonicalDirectory: "/work/repo-a" }

function publication(id: string, at: number) {
  return {
    id,
    checkoutId: checkout.checkoutId,
    sourceSessionId: `session-${id}`,
    scope: { mode: "working-tree" as const, base: "main" },
    baseRef: "main",
    headRef: "working-tree snapshot",
    sourceFingerprint: `fingerprint-${id}`,
    capturedPatch: "diff --git a/src/file.ts b/src/file.ts",
    changedFiles: ["src/file.ts"],
    createdAt: at,
    expiresAt: at + MAX_RETENTION_MS,
    summary: { statement: "Review summary" },
    findings: [
      {
        file: "src/file.ts",
        line: 2,
        severity: "High" as const,
        title: "Validate input",
        type: "bug" as const,
        context: "if (value)",
        problem: "Empty input is not validated.",
        violation: "Inputs must be validated.",
        proposedFix: "Check for null.",
      },
    ],
  }
}

describe("checkout-scoped review storage", () => {
  test("dissolves clean reviews immediately while retaining their evidence", async () => {
    const store = createCheckoutStore(new MemoryStorage(), () => 100)
    const result = await store.appendReview(checkout, { ...publication("clean", 100), findings: [] })
    expect(result.state.reviews[0]?.dissolvedAt).toBe(100)
    expect((await store.get(checkout)).reviews[0]?.capturedPatch).toContain("diff --git")
  })

  test("dissolves every review with no open members without deleting findings or restoring on reopen", async () => {
    let now = 100
    const store = createCheckoutStore(new MemoryStorage(), () => now)
    await store.appendReview(checkout, publication("first", now))
    await store.appendReview(checkout, publication("second", now))
    expect((await store.get(checkout)).reviews.every((review) => review.dissolvedAt === undefined)).toBe(true)
    now = 200
    const closed = await store.mutate(checkout, undefined, (state) => {
      state.findings[0]!.state = "ignored"
    })
    expect(closed.state.reviews.map((review) => review.dissolvedAt)).toEqual([200, 200])
    expect(closed.state.findings[0]?.occurrences).toHaveLength(2)
    expect(closed.state.reviews.map((review) => review.findings.length)).toEqual([1, 1])
    now = 300
    const reopened = await store.mutate(checkout, undefined, (state) => {
      state.findings[0]!.state = "open"
    })
    expect(reopened.state.reviews.map((review) => review.dissolvedAt)).toEqual([200, 200])
  })

  test("existing zero-open reviews dissolve on load and are persisted", async () => {
    const storage = new MemoryStorage()
    let now = 100
    const store = createCheckoutStore(storage, () => now)
    await store.appendReview(checkout, publication("existing", now))
    const key = `${CHECKOUT_STORE_PREFIX}${checkout.checkoutId}`
    const saved = structuredClone(storage.values.get(key)) as any
    saved.findings[0].state = "fixed"
    await storage.set(key, saved)
    now = 200
    const state = await store.get(checkout)
    expect(state.reviews[0]?.dissolvedAt).toBe(200)
    expect((storage.values.get(key) as any).reviews[0].dissolvedAt).toBe(200)
    expect(state.findings[0]?.state).toBe("fixed")
  })

  test("a review remains available until all its distinct members are closed", async () => {
    const store = createCheckoutStore(new MemoryStorage(), () => 100)
    const source = publication("mixed", 100)
    await store.appendReview(checkout, {
      ...source,
      findings: [source.findings[0]!, { ...source.findings[0]!, line: 8, title: "Other defect" }],
    })
    const first = await store.mutate(checkout, undefined, (state) => {
      state.findings[0]!.state = "fixed"
    })
    expect(first.state.reviews[0]?.dissolvedAt).toBeUndefined()
    const last = await store.mutate(checkout, undefined, (state) => {
      state.findings[1]!.state = "deferred"
    })
    expect(last.state.reviews[0]?.dissolvedAt).toBe(100)
    expect(last.state.findings).toHaveLength(2)
  })

  test("shares findings across sessions and isolates another checkout", async () => {
    const storage = new MemoryStorage()
    const store = createCheckoutStore(storage, () => 100)
    await store.mutate(checkout, undefined, (state) => {
      state.nextFindingNumber += 1
    })
    expect((await store.get(checkout)).nextFindingNumber).toBe(2)
    await expect(store.get({ checkoutId: "checkout-a", canonicalDirectory: "/work/other" })).rejects.toThrow(
      "identity mismatch",
    )
  })

  test("expires review payloads at the hard 30-day deadline", async () => {
    let now = 10
    const storage = new MemoryStorage()
    const store = createCheckoutStore(storage, () => now)
    await store.mutate(checkout, undefined, (state) => {
      state.reviews.push({
        id: "review-1",
        checkoutId: checkout.checkoutId,
        sourceSessionId: "session-1",
        scope: { mode: "working-tree", base: "main" },
        baseRef: "base",
        headRef: "head",
        sourceFingerprint: "fingerprint",
        capturedPatch: "patch",
        changedFiles: [],
        createdAt: now,
        expiresAt: now + MAX_RETENTION_MS,
        summary: { counts: { High: 0, Medium: 0, Low: 0 }, findingIds: [] },
        findings: [],
      })
    })
    now += MAX_RETENTION_MS
    expect((await store.get(checkout)).reviews).toHaveLength(0)
    const saved = storage.values.get(`${CHECKOUT_STORE_PREFIX}${checkout.checkoutId}`) as { reviews: unknown[] }
    expect(saved.reviews).toHaveLength(0)
  })

  test("assigns stable IDs across sessions and records later recurrence", async () => {
    let now = 100
    const store = createCheckoutStore(new MemoryStorage(), () => now)
    const first = await store.appendReview(checkout, publication("review-1", now))
    now += 100
    const second = await store.appendReview(checkout, publication("review-2", now))
    expect(first.ids).toEqual(["CB-0001"])
    expect(second.ids).toEqual(first.ids)
    expect(second.state.findings[0]?.occurrences.map((item) => item.sessionId)).toEqual([
      "session-review-1",
      "session-review-2",
    ])
    expect((await store.appendReview(checkout, publication("review-2", now))).ids).toEqual(first.ids)
  })

  test("reserves review admission once so retries cannot relaunch", async () => {
    const store = createCheckoutStore(new MemoryStorage(), () => 200)
    const request = {
      id: "request-1",
      sessionId: "session-1",
      scope: "all-vs-base" as const,
      status: "uncertain" as const,
      createdAt: 200,
      message: "Admission uncertain",
      snapshot: {
        scope: publication("published", 200).scope,
        headRef: "head",
        sourceFingerprint: "fingerprint-published",
        capturedPatch: publication("published", 200).capturedPatch,
        changedFiles: ["src/file.ts"],
        capturedAt: 200,
      },
    }
    const first = await store.reserveReviewRequest(checkout, request)
    const retry = await store.reserveReviewRequest(checkout, { ...request, message: "retry" })
    const secondClick = await store.reserveReviewRequest(checkout, { ...request, id: "request-2" })
    expect(first.created).toBe(true)
    expect(retry.created).toBe(false)
    expect(secondClick.created).toBe(false)
    expect(retry.request.message).toBe("Admission uncertain")
    await store.updateReviewRequest(checkout, request.id, (saved) => {
      saved.status = "queued"
      saved.message = "Queued"
    })
    expect((await store.get(checkout)).reviewRequests[0]?.status).toBe("queued")
    const result = publication("published", 200)
    result.sourceSessionId = "session-1"
    const finished = await store.appendReview(checkout, { ...result, sourceRequestId: request.id })
    expect(finished.state.reviewRequests[0]?.status).toBe("completed")
  })

  for (const olderAt of [100, 200]) {
    test(`keeps publication evidence separate from aggregates at capture time ${olderAt}`, async () => {
      const store = createCheckoutStore(new MemoryStorage(), () => 300)
      const newer: ReviewPublication = publication("newer", 200)
      newer.findings[0]!.line = 20
      newer.findings[0]!.severity = "Low"
      newer.findings[0]!.proposedFix = "New advice"
      newer.findings[0]!.patch = { diff: "new patch", sourceReviewId: newer.id, createdAt: 200 }
      await store.appendReview(checkout, newer)
      await store.mutate(checkout, undefined, (state) => {
        state.findings[0]!.directive = { kind: "custom", text: "Current user steering", updatedAt: 250 }
        state.findings[0]!.state = "ignored"
        state.findings[0]!.version += 1
      })
      const before = (await store.get(checkout)).findings[0]!
      const older: ReviewPublication = publication("older", olderAt)
      older.findings[0]!.proposedFix = "Older advice"
      const result = await store.appendReview(checkout, older)
      const historical = result.state.reviews.find((review) => review.id === older.id)!
      expect(historical.summary.findingIds).toEqual(result.ids)
      expect(historical.summary.counts).toEqual({ High: 1, Medium: 0, Low: 0 })
      expect(historical.findings[0]).toMatchObject({
        ...older.findings[0],
        id: before.id,
        createdAt: olderAt,
        state: "open",
        version: 1,
      })
      expect(historical.findings[0]?.directive).toBeUndefined()
      expect(historical.findings[0]?.patch).toBeUndefined()
      expect(historical.findings[0]?.occurrences.map((occurrence) => occurrence.reviewId)).toEqual([older.id])
      expect(historical.findings[0]?.history).toHaveLength(1)
      const aggregate = result.state.findings[0]!
      expect(aggregate.line).toBe(20)
      expect(aggregate.severity).toBe("Low")
      expect(aggregate.proposedFix).toBe("New advice")
      expect(aggregate.patch?.sourceReviewId).toBe(newer.id)
      expect(aggregate.directive?.text).toBe("Current user steering")
      expect(aggregate.state).toBe("ignored")
      expect(aggregate.version).toBe(before.version)
      const first = result.state.reviews.find((review) => review.id === newer.id)!
      expect(first.findings[0]?.proposedFix).toBe("New advice")
      expect(first.summary.counts).toEqual({ High: 0, Medium: 0, Low: 1 })
    })
  }

  test("keeps each executable suggestion bound to its own review", async () => {
    const store = createCheckoutStore(new MemoryStorage(), () => 300)
    for (const [id, at] of [
      ["newer", 200],
      ["older", 100],
    ] as const) {
      const incoming: ReviewPublication = publication(id, at)
      incoming.findings[0]!.patch = { diff: `${id} patch`, sourceReviewId: id, createdAt: at }
      await store.appendReview(checkout, incoming)
    }
    const state = await store.get(checkout)
    for (const review of state.reviews) {
      expect(review.findings[0]?.patch?.sourceReviewId).toBe(review.id)
      expect(review.findings[0]?.patch?.diff).toBe(`${review.id} patch`)
    }
    expect(state.findings[0]?.patch?.sourceReviewId).toBe("newer")
  })

  test("prunes expired instructions from embedded snapshots as well as current findings", async () => {
    let now = 100
    const store = createCheckoutStore(new MemoryStorage(), () => now)
    await store.appendReview(checkout, publication("old", now))
    await store.mutate(checkout, undefined, (state) => {
      state.findings[0]!.directive = { kind: "custom", text: "private old draft", updatedAt: now }
    })
    now = 200
    await store.appendReview(checkout, publication("new", now))
    now = 100 + MAX_RETENTION_MS
    const retained = await store.get(checkout)
    expect(retained.reviews).toHaveLength(1)
    expect(retained.findings[0]?.directive).toBeUndefined()
    expect(retained.reviews[0]?.findings[0]?.directive).toBeUndefined()
  })

  test("rejects publication outside its captured selection", async () => {
    const store = createCheckoutStore(new MemoryStorage(), () => 100)
    const report = publication("captured", 100)
    await store.reserveReviewRequest(checkout, {
      id: "capture-1",
      sessionId: report.sourceSessionId,
      scope: "all-vs-base",
      status: "uncertain",
      createdAt: 100,
      message: "reserved",
      snapshot: {
        scope: report.scope,
        headRef: "head",
        sourceFingerprint: report.sourceFingerprint,
        capturedPatch: report.capturedPatch,
        changedFiles: ["other.ts"],
        capturedAt: 100,
      },
    })
    await expect(store.appendReview(checkout, { ...report, sourceRequestId: "capture-1" })).rejects.toThrow("outside")
    expect((await store.get(checkout)).findings).toHaveLength(0)
  })

  test("requires confirmation and blocks purge while a writer is active", async () => {
    const storage = new MemoryStorage()
    const store = createCheckoutStore(storage, () => 100)
    await expect(store.purge(checkout, false)).rejects.toThrow("confirmation")
    await store.mutate(checkout, undefined, (state) => {
      state.patchAttempts.push({
        id: "attempt-1",
        findingId: "CB-0001",
        findingVersion: 1,
        sourceSessionId: "session-1",
        diffHash: "hash",
        files: [],
        status: "applying",
        createdAt: 100,
      })
    })
    await expect(store.purge(checkout, true)).rejects.toThrow("patch attempts")
    expect(storage.values.has(`${CHECKOUT_STORE_PREFIX}${checkout.checkoutId}`)).toBe(true)
  })

  test("migrates fixChoice, retired child batches and child-run review requests on load", async () => {
    const storage = new MemoryStorage()
    const store = createCheckoutStore(storage, () => 100)
    await store.appendReview(checkout, publication("legacy", 100))
    const key = `${CHECKOUT_STORE_PREFIX}${checkout.checkoutId}`
    const saved = structuredClone(storage.values.get(key)) as any
    delete saved.findings[0].fixChoice
    delete saved.reviews[0].findings[0].fixChoice
    saved.findings.push({ ...saved.findings[0], id: "CB-0009", title: "Steered", fixChoice: undefined })
    saved.findings[1].directive = { kind: "custom", text: "Keep the API", updatedAt: 100 }
    saved.dispatches = [
      {
        id: "fix_1",
        checkoutId: checkout.checkoutId,
        sourceSessionId: "s",
        childSessionId: "c",
        agentId: "build",
        findingIds: ["CB-0001"],
        status: "running",
        createdAt: 100,
        updatedAt: 100,
      },
      {
        id: "dispatch-1",
        actionId: "a",
        sourceSessionId: "s",
        target: "plan",
        ids: ["CB-0001"],
        versions: { "CB-0001": 1 },
        at: 100,
        status: "sent",
      },
    ]
    saved.reviewRequests = [
      {
        id: "r1",
        sessionId: "s",
        childSessionId: "child",
        scope: "conversation",
        status: "running",
        createdAt: 100,
        message: "running",
      },
    ]
    storage.values.set(key, saved)
    const state = await store.get(checkout)
    expect(state.findings.map((finding) => finding.fixChoice)).toEqual(["recommended", "steering"])
    expect(state.reviews[0]!.findings[0]!.fixChoice).toBe("recommended")
    expect(state.dispatches.map((record) => record.id)).toEqual(["dispatch-1"])
    expect(state.reviewRequests[0]).not.toHaveProperty("childSessionId")
    expect(state.reviewRequests[0]!.status).toBe("cancelled")
    // The migration is persisted once, with a revision bump.
    expect((storage.values.get(key) as any).revision).toBe(saved.revision + 1)
    expect((await store.get(checkout)).revision).toBe(saved.revision + 1)
  })

  test("purge atomically clears payloads and advances its persistent reset identity", async () => {
    const storage = new MemoryStorage()
    const store = createCheckoutStore(storage, () => 100)
    await store.appendReview(checkout, publication("before-purge", 100))
    const before = await store.get(checkout)
    const set = storage.set.bind(storage)
    storage.set = async () => {
      throw new Error("storage unavailable")
    }
    await expect(store.purge(checkout, true)).rejects.toThrow("storage unavailable")
    expect(await store.get(checkout)).toEqual(before)
    storage.set = set
    await store.purge(checkout, true)
    const empty = await store.get(checkout)
    expect(empty.epoch).toBe(1)
    expect(empty.revision).toBe(0)
    expect(empty.findings).toEqual([])
    expect(empty.reviews).toEqual([])
    await store.purge(checkout, true)
    expect((await store.get(checkout)).epoch).toBe(2)
  })
})
