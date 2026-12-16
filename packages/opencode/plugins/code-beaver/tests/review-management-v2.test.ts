import { expect, test } from "bun:test"
import { createCheckoutStore } from "../src/modules/findings/adapters/driven/checkout-store.adapter"
import { migrate, retained } from "../src/modules/findings/domain/checkout-state"
import { createFindingsService } from "../src/modules/findings/application/findings-service"
import { createReviewService } from "../src/modules/reviews/application/review-service"
import { createFindingCheckService } from "../src/modules/findings/application/finding-check-service"
import { DAY_MS, deadline, reviewAvailable } from "../src/contracts/review-policy"
import { availableReviews, viewFindings } from "../src/ui/state/review-views"
import type { ReviewPublication } from "../src/contracts/review"
import { memoryChatSession, memoryCheckSession } from "./fakes-v2"
import { resolvedReviewer } from "./surface-fixtures-v2"

async function fixture() {
  let time = 100
  const values = new Map<string, unknown>()
  const store = createCheckoutStore(
    {
      get: async (key) => structuredClone(values.get(key)),
      set: async (key, value) => {
        values.set(key, structuredClone(value))
      },
      remove: async (key) => {
        values.delete(key)
      },
    },
    () => time,
  )
  const checkout = { checkoutId: "review-views", canonicalDirectory: "/work/review-views" }
  const sessions = memoryChatSession([{ id: "parent", location: { directory: checkout.canonicalDirectory } }])
  const service = createReviewService(
    {
      store,
      sessions: sessions.chat,
      agents: { list: async () => [] },
      refs: { list: async () => [] },
      source: {} as never,
    },
    () => time,
  )
  const publication = (id: string, titles: string[], days = 30): ReviewPublication => ({
    id,
    name: id,
    checkoutId: checkout.checkoutId,
    sourceSessionId: "parent",
    scope: { mode: "uncommitted", base: "HEAD" },
    sourceFingerprint: id,
    capturedPatch: "diff --git a/file.ts b/file.ts",
    changedFiles: ["file.ts"],
    createdAt: time,
    expiresAt: deadline(time, days),
    summary: { statement: id },
    findings: titles.map((title) => ({
      file: "file.ts",
      line: 1,
      severity: "High",
      title,
      type: "bug",
      context: "code",
      problem: title,
      violation: "rule",
      proposedFix: "fix",
    })),
  })
  return {
    store,
    checkout,
    service,
    sessions,
    publication,
    now: () => time,
    at: (at: number) => {
      time = at
    },
  }
}

test("manual dissolution removes only a proposed view, preserves shared IDs and all finding bytes", async () => {
  const f = await fixture()
  await f.store.appendReview(f.checkout, f.publication("A", ["shared", "only A"]))
  f.at(200)
  await f.store.appendReview(f.checkout, f.publication("B", ["shared", "only B"]))
  await f.store.mutate(f.checkout, undefined, (state) => {
    state.findings[0]!.state = "ignored"
    state.findings[1]!.state = "fixed"
    state.findings[1]!.directive = { kind: "custom", text: "Preserve steering", updatedAt: f.now() }
  })
  const before = await f.store.get(f.checkout)
  const guard = { reviewId: "A", expectedRevision: before.revision, dissolve: true }
  await f.service.manage(f.checkout, guard)
  await f.service.manage(f.checkout, guard)
  const after = await f.store.get(f.checkout)
  expect(after.findings).toEqual(before.findings)
  expect(after.reviews.map((r) => r.expiresAt)).toEqual(before.reviews.map((r) => r.expiresAt))
  const reviews = after.reviews.filter((r) => r.kind !== "audit") as import("../src/contracts/review").ReviewSnapshot[]
  expect(availableReviews(reviews, f.now()).map((r) => r.id)).toEqual(["B"])
  expect(viewFindings(after.findings, reviews, "all", f.now())).toHaveLength(3)
  expect(viewFindings(after.findings, reviews, "misc", f.now()).map((r) => r.title)).toEqual(["only A"])
  expect(viewFindings(after.findings, reviews, { reviewId: "B" }, f.now()).map((r) => r.title)).toEqual([
    "shared",
    "only B",
  ])
})

test("automatic dissolution at 15 days does not prune evidence or findings; actual expiry still does", async () => {
  const f = await fixture()
  await f.store.appendReview(f.checkout, f.publication("A", ["one"]))
  const before = await f.store.get(f.checkout)
  const review = before.reviews[0]!
  expect(reviewAvailable(review, 100 + 15 * DAY_MS - 1)).toBe(true)
  expect(reviewAvailable(review, 100 + 15 * DAY_MS)).toBe(false)
  f.at(100 + 15 * DAY_MS)
  const dissolved = await f.store.get(f.checkout)
  expect(dissolved.reviews[0]!.dissolvedAt).toBe(f.now())
  expect(dissolved.findings).toEqual(before.findings)
  expect(dissolved.reviews[0]!.findings).toEqual(before.reviews[0]!.findings)
  f.at(100 + 30 * DAY_MS)
  expect((await f.store.get(f.checkout)).findings).toEqual([])
})

test("future-only settings and recurrence preserve previously promised absolute deadlines", async () => {
  const f = await fixture()
  await f.store.appendReview(f.checkout, f.publication("A", ["shared"]))
  const findings = createFindingsService({ store: f.store }, f.now)
  const state = await f.store.get(f.checkout)
  await findings.updateSettings(f.checkout, state.revision, { base: "HEAD", findingRetentionDays: 60, reviewDissolveDays: 2 })
  f.at(200)
  await f.store.appendReview(f.checkout, f.publication("B", ["shared"], 60))
  const second = await f.store.get(f.checkout)
  expect(second.reviews[0]!.expiresAt).toBe(100 + 30 * DAY_MS)
  expect(second.reviews[0]!.dissolveAt).toBe(100 + 15 * DAY_MS)
  expect(second.reviews[1]!.dissolveAt).toBe(200 + 2 * DAY_MS)
  await findings.updateSettings(f.checkout, second.revision, { base: "HEAD", findingRetentionDays: 1 })
  f.at(300)
  await f.store.appendReview(f.checkout, f.publication("C", ["shared"], 1))
  f.at(100 + 31 * DAY_MS)
  const retainedState = await f.store.get(f.checkout)
  expect(retainedState.reviews.map((r) => r.id)).toEqual(["B"])
  expect(retainedState.findings[0]!.id).toBe("CB-0001")
  expect(retainedState.findings[0]!.occurrences.map((r) => r.reviewId)).toEqual(["B"])
})

test("migration is idempotent, preserves old expiries, and does not promote retired records", async () => {
  const f = await fixture()
  await f.store.appendReview(f.checkout, f.publication("A", ["one"]))
  const state = await f.store.get(f.checkout)
  delete state.reviews[0]!.dissolveAt
  const expiry = state.reviews[0]!.expiresAt
  expect(migrate(state)).toBe(true)
  expect(migrate(state)).toBe(false)
  expect(state.reviews[0]!.expiresAt).toBe(expiry)
  expect(state.reviews[0]!.dissolveAt).toBe(100 + 15 * DAY_MS)
  retained(state, 100 + 16 * DAY_MS)
  expect(state.findings).toHaveLength(1)
})

test("duration validation rejects invalid values", async () => {
  const f = await fixture()
  for (const days of [0, -1, 1.2, NaN, Infinity, Number.MAX_SAFE_INTEGER]) expect(() => deadline(100, days)).toThrow()
  const findings = createFindingsService({ store: f.store }, f.now)
  const state = await f.store.get(f.checkout)
  await expect(
    findings.updateSettings(f.checkout, state.revision, {
      base: "HEAD",
      findingRetentionDays: 0,
    }),
  ).rejects.toThrow()
  expect((await f.store.get(f.checkout)).reviews).toEqual([])
})

test("rename is revision/epoch guarded and review-specific checks freeze older membership", async () => {
  const f = await fixture()
  await f.store.appendReview(f.checkout, f.publication("A", ["one"]))
  f.at(200)
  await f.store.appendReview(f.checkout, f.publication("B", ["two"]))
  const state = await f.store.get(f.checkout)
  await expect(
    f.service.manage(f.checkout, { reviewId: "A", expectedRevision: state.revision - 1, name: "Renamed" }),
  ).rejects.toThrow()
  await expect(
    f.service.manage(
      { ...f.checkout, expectedEpoch: 1 },
      { reviewId: "A", expectedRevision: state.revision, dissolve: true },
    ),
  ).rejects.toThrow("reset")
  await f.service.manage(f.checkout, { reviewId: "A", expectedRevision: state.revision, name: "Security" })
  expect((await f.store.get(f.checkout)).reviews[0]!.name).toBe("Security")
  // Isolated reviewer child: the frozen membership still comes from review A.
  const childSessions = memoryCheckSession([{ id: "parent", location: { directory: f.checkout.canonicalDirectory } }])
  const checks = createFindingCheckService({ store: f.store, sessions: childSessions.chat, resolveReviewer: resolvedReviewer })
  const check = await checks.start(f.checkout, { sessionID: "parent", actionID: "check-old", reviewId: "A" })
  expect(check.started).toBe(true)
  expect((childSessions.prompts[0] as { text: string }).text).toContain('"title":"one"')
  expect((childSessions.prompts[0] as { text: string }).text).not.toContain('"title":"two"')
  expect(childSessions.created[0].agent).toBe("Sherlock")
  await expect(
    checks.start(f.checkout, { sessionID: "parent", actionID: "missing", reviewId: "missing" }),
  ).rejects.toThrow("unavailable")
})
