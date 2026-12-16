import { expect, test } from "bun:test"
import { mkdtemp, writeFile, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { checkoutContext } from "../src/modules/findings/adapters/driven/checkout-resolver.adapter"
import { createCheckoutStore } from "../src/modules/findings/adapters/driven/checkout-store.adapter"
import { createReviewService } from "../src/modules/reviews/application/review-service"
import { runGit } from "../src/adapters/driven/git/git"
import { memoryChatSession } from "./fakes-v2"
import { createMaintenanceService } from "../src/modules/maintenance/application/maintenance-service"
import { createHash } from "node:crypto"
import { CHECKOUT_STORE_PREFIX, MAX_RETENTION_MS } from "../src/modules/findings/domain/checkout-state"
import { createReviewSourceAdapter } from "../src/modules/reviews/adapters/driven/review-source.adapter"

test("branch refs survive commits, detached commits isolate, and stale writes/completions reject", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "beaver-branch-"))
  try {
    for (const args of [
      ["init", "-b", "main"],
      ["config", "user.name", "Fixture"],
      ["config", "user.email", "fixture@example.invalid"],
    ])
      expect((await runGit(directory, args)).code).toBe(0)
    await writeFile(path.join(directory, "file.ts"), "one\n")
    await runGit(directory, ["add", "."])
    await runGit(directory, ["commit", "-m", "initial"])
    const main = await checkoutContext(directory)
    expect(main.scopeRef).toBe("refs/heads/main")
    const values = new Map<string, unknown>()
    const store = createCheckoutStore({
      get: async (key) => values.get(key),
      set: async (key, value) => {
        values.set(key, structuredClone(value))
      },
      remove: async (key) => {
        values.delete(key)
      },
    })
    await store.mutate(main, undefined, (state) => {
      state.settings.base = "main"
    })
    await writeFile(path.join(directory, "file.ts"), "changed\n")
    const sessions = memoryChatSession([{ id: "parent", location: { directory } }])
    const reviews = createReviewService({
      store,
      sessions: sessions.chat,
      agents: { list: async () => [] },
      refs: { list: async () => [] },
      source: createReviewSourceAdapter(),
    })
    const captured = await reviews.capture(main, "parent", { scope: "uncommitted" })
    const report = {
      scope: { mode: "working-tree" },
      language: "en",
      summary: "Checked source",
      steering: { detected: false, files: [], status: "Warn" },
      changes: [],
      findings: [],
      clean: { statement: "No defects; execution unverified" },
      testingAdvice: ["Source inspection only"],
    }
    await runGit(directory, ["checkout", "-b", "feature"])
    const feature = await checkoutContext(directory)
    expect(feature.checkoutId).not.toBe(main.checkoutId)
    expect((await store.get(feature)).findings).toEqual([])
    await expect(
      reviews.publish(feature, "parent", {
        requestID: captured.requestID,
        sourceFingerprint: captured.sourceFingerprint,
        report,
      }),
    ).rejects.toThrow("another session or has expired")
    await expect(
      reviews.publish(main, "parent", {
        requestID: captured.requestID,
        sourceFingerprint: captured.sourceFingerprint,
        report,
      }),
    ).rejects.toThrow("Branch changed")
    await expect(
      reviews.publish(feature, "parent", {
        kind: "audit",
        report,
        expectedCheckoutId: main.checkoutId,
        expectedEpoch: 0,
      }),
    ).rejects.toThrow("captured reviews only")
    await expect(
      store.mutate(main, undefined, (state) => {
        state.settings.base = "foreign"
      }),
    ).rejects.toThrow("Branch changed")
    await runGit(directory, ["checkout", "main"])
    expect((await checkoutContext(directory)).checkoutId).toBe(main.checkoutId)
    await writeFile(path.join(directory, "file.ts"), "two\n")
    await runGit(directory, ["commit", "-am", "second"])
    expect((await checkoutContext(directory)).checkoutId).toBe(main.checkoutId)
    await runGit(directory, ["checkout", "--detach"])
    const detached = await checkoutContext(directory)
    expect(detached.scopeRef).toMatch(/^detached:[a-f0-9]{40}$/)
    expect(detached.checkoutId).not.toBe(main.checkoutId)
    await runGit(directory, ["checkout", "HEAD~1"])
    expect((await checkoutContext(directory)).checkoutId).not.toBe(detached.checkoutId)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("cancellation and interruption cannot settle another session's shared-scope request", async () => {
  const { surfaceFixture } = await import("./surface-fixtures-v2")
  const f = await surfaceFixture()
  await f.store.reserveReviewRequest(f.checkout, {
    id: "request",
    sessionId: "parent",
    scope: "conversation",
    createdAt: 100,
    status: "uncertain",
    message: "pending",
  })
  const sessions = memoryChatSession()
  const reviews = createReviewService(
    {
      store: f.store,
      sessions: sessions.chat,
      agents: { list: async () => [] },
      refs: { list: async () => [] },
      source: {
        capture: async () => {
          throw new Error("unused")
        },
        defaultBase: async () => "main",
      },
    },
    f.now,
  )
  await expect(reviews.cancel(f.checkout, "other", "request", true)).rejects.toThrow("another session")
  await reviews.endActive(f.checkout, "other", 100, "stopped")
  expect((await f.store.get(f.checkout)).reviewRequests[0].status).toBe("uncertain")
  await reviews.cancel(f.checkout, "parent", "request", true)
  expect((await f.store.get(f.checkout)).reviewRequests[0].status).toBe("cancelled")
})

test("legacy viewing prunes only a clone, preserves own-session settings and never imports findings", async () => {
  const { surfaceFixture } = await import("./surface-fixtures-v2")
  const f = await surfaceFixture()
  const id = createHash("sha256").update(`${f.checkout.canonicalDirectory}\0parent`).digest("hex")
  const key = `${CHECKOUT_STORE_PREFIX}${id}`
  const legacy = await f.store.get(f.checkout)
  legacy.settings = { reviewerId: "Sherlock", base: "release", display: { motion: false } }
  legacy.reviews.push({
    ...structuredClone(legacy.reviews[0]),
    id: "expired",
    createdAt: -MAX_RETENTION_MS,
    expiresAt: 99,
  })
  legacy.reviews.push({
    ...structuredClone(legacy.reviews[0]),
    id: "retired-audit",
    kind: "audit",
    scope: { mode: "no-diff" },
    sourceFingerprint: "no-captured-diff",
  } as never)
  f.raw.set(key, structuredClone(legacy))
  const bytes = JSON.stringify(f.raw.get(key))
  const maintenance = createMaintenanceService(
    {
      store: f.store,
      storage: { ...f.storage, scan: async () => ({ entries: [] }) },
      sessions: f.sessions.chat,
      checkouts: { resolve: async () => f.checkout },
      artifacts: { create: async () => "/unused", remove: async () => {} },
    },
    f.now,
  )
  const viewed = await maintenance.previousSession(f.checkout, "parent")
  expect(viewed.readOnly).toBe(true)
  expect(viewed.reviews).toHaveLength(1)
  expect(viewed.settings).toEqual(legacy.settings)
  expect(JSON.stringify(f.raw.get(key))).toBe(bytes)
  expect((await maintenance.previousSession(f.checkout, "other")).reviews).toEqual([])
  expect((await f.store.get({ ...f.checkout, checkoutId: "b".repeat(64) })).findings).toEqual([])
})
