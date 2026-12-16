import { expect, test } from "bun:test"
import { createReviewService, reviewPrompt } from "../src/modules/reviews/application/review-service"
import { createCheckoutStore, MAX_RETENTION_MS } from "../src/modules/findings/adapters/driven/checkout-store.adapter"
import { createFindingsService } from "../src/modules/findings/application/findings-service"
import { createFindingCheckService } from "../src/modules/findings/application/finding-check-service"
import { registerReviewTools } from "../src/hosts/opencode/register-tools"
import { validateRpcOutput } from "./rpc-contract.mjs"
import { checkout, draft, diff, fakeHost, MemoryStorage, seed } from "./helpers-v2"
import { memoryChatSession, memoryCheckSession } from "./fakes-v2"
import { resolvedReviewer } from "./surface-fixtures-v2"
import type { CapturedReviewSource } from "../src/contracts/review"

async function fixture() {
  const storage = new MemoryStorage()
  const store = createCheckoutStore(storage, () => 100)
  const sessions = memoryChatSession([{ id: "parent", location: { directory: checkout.canonicalDirectory } }])
  const snapshot: CapturedReviewSource = {
    scope: { mode: "uncommitted", base: "HEAD" },
    baseRef: "HEAD",
    headRef: "a".repeat(40),
    sourceFingerprint: "captured-fingerprint",
    capturedPatch: diff,
    changedFiles: [draft.file],
    capturedAt: 100,
  }
  const reviews = createReviewService(
    {
      store,
      sessions: sessions.chat,
      agents: { list: async () => [] },
      refs: { list: async () => [] },
      source: { capture: async () => snapshot, defaultBase: async () => "HEAD" },
    },
    () => 100,
  )
  const request = await reviews.capture(checkout, "parent", { scope: "uncommitted" })
  const { proposedFix, ...finding } = draft
  const report = {
    scope: { mode: "working-tree" },
    language: "en",
    summary: "One captured finding",
    steering: { detected: false, files: [], status: "Warn" },
    changes: [{ file: draft.file, purpose: "Update" }],
    findings: [{ ...finding, fix_suggestion: proposedFix }],
  }
  return { storage, store, reviews, request, report }
}

test("captured one-finding reviews support omitted or explicit review kind and stable IDs", async () => {
  const f = await fixture()
  const input = { requestID: f.request.requestID, sourceFingerprint: f.request.sourceFingerprint, report: f.report }
  const result = await f.reviews.publish(checkout, "parent", input)
  expect(result.kind).toBe("review")
  expect(result.ids).toEqual(["CB-0001"])
  expect(result.report).toContain("```code-beaver-finding")
  expect((await f.reviews.publish(checkout, "parent", { ...input, kind: "review" })).ids).toEqual(result.ids)
  expect((await f.store.get(checkout)).reviews).toHaveLength(1)
})

test("retired payloads and missing capture never mutate state or complete a pending review", async () => {
  const f = await fixture()
  const before = await f.store.get(checkout)
  for (const input of [
    { kind: "audit", report: f.report },
    { kind: "audit", requestID: f.request.requestID, sourceFingerprint: f.request.sourceFingerprint, report: f.report },
    {
      report: { ...f.report, scope: { mode: "no-diff" } },
      requestID: f.request.requestID,
      sourceFingerprint: f.request.sourceFingerprint,
    },
    { report: f.report },
    { requestID: f.request.requestID, report: f.report },
  ])
    await expect(f.reviews.publish(checkout, "parent", input as never)).rejects.toThrow()
  expect(await f.store.get(checkout)).toEqual(before)
  expect(f.reviews).not.toHaveProperty("publishFinding")
  const prompt = reviewPrompt({ requestID: "request", scope: "conversation" })
  expect(prompt).toContain("BEFORE analysis")
  expect(prompt).not.toMatch(/audit|no-diff|finding_publish/)
})

test("removed tool is absent and the real publication schema rejects stale kind and scope", async () => {
  const f = await fixture()
  const host = fakeHost(checkout.canonicalDirectory, f.storage).host
  const tools = new Map<string, any>()
  const events: string[] = []
  await registerReviewTools(
    {
      ...host,
      tool: {
        transform: async (edit: any) => {
          edit({ add: (definition: any) => tools.set(definition.name, definition) })
          return { dispose: async () => {} }
        },
      },
    } as never,
    {
      reviews: f.reviews,
      findings: createFindingsService({ store: f.store }),
      assertSession: async () => checkout,
      changed: async (id: string) => {
        events.push(id)
      },
    } as never,
  )
  expect(tools.has("code_beaver_finding_publish")).toBe(false)
  const tool = tools.get("code_beaver_review_publish")
  const validate = (input: unknown) => validateRpcOutput({ methods: { input: { output: tool.input } } }, "input", input)
  const input = { requestID: f.request.requestID, sourceFingerprint: f.request.sourceFingerprint, report: f.report }
  const before = await f.store.get(checkout)
  expect(() => validate({ ...input, kind: "audit" })).toThrow()
  expect(() => validate({ ...input, report: { ...f.report, scope: { mode: "no-diff" } } })).toThrow()
  expect(await f.store.get(checkout)).toEqual(before)
  expect(events).toEqual([])
  validate(input)
  validate({ ...input, kind: "review" })
  const result = await tool.execute(input, { sessionID: "parent" })
  expect(result.content).toContain("CB-0001")
  expect(events).toEqual(["parent"])
})

test("retired storage stays byte-identical on reads, hidden from reviews, and retains shared findings until expiry", async () => {
  let now = 200
  const storage = new MemoryStorage()
  const { context } = await seed(storage)
  const store = createCheckoutStore(storage, () => now)
  await store.mutate(context, undefined, (state) => {
    const original = state.reviews[0]!
    const oldFinding = {
      ...structuredClone(state.findings[0]!),
      id: "CB-0099",
      createdAt: 200,
      patch: undefined,
      history: [{ state: "open" as const, actor: "review", at: 200 }],
      occurrences: [{ reviewId: "retired", sessionId: "parent", at: 200 }],
    }
    state.findings.push(oldFinding)
    state.reviews.push({
      ...structuredClone(original),
      id: "retired",
      kind: "audit",
      scope: { mode: "no-diff" },
      sourceFingerprint: "no-captured-diff",
      capturedPatch: diff,
      createdAt: 200,
      expiresAt: 200 + MAX_RETENTION_MS,
      summary: { counts: { High: 1, Medium: 0, Low: 0 }, findingIds: [oldFinding.id] },
      findings: [oldFinding],
    })
  })
  const before = JSON.stringify([...storage.values])
  const findings = createFindingsService({ store }, () => now)
  const visible = await findings.get(context)
  expect(visible.reviews.map((r) => r.id)).toEqual(["review-1"])
  expect(visible.findings.map((f) => f.id)).toEqual(["CB-0001", "CB-0099"])
  expect(JSON.stringify([...storage.values])).toBe(before)
  const sessions = memoryCheckSession([{ id: "parent", location: { directory: context.canonicalDirectory } }])
  const checks = createFindingCheckService({ store, sessions: sessions.chat, resolveReviewer: resolvedReviewer })
  await checks.start(context, { sessionID: "parent", actionID: "all" })
  const sent = (index: number) => (sessions.prompts[index] as { text: string }).text
  expect(sent(0)).toContain('"id":"CB-0001"')
  expect(sent(0)).not.toContain('"id":"CB-0099"')
  await checks.start(context, { sessionID: "parent", actionID: "single", findingId: "CB-0099" })
  expect(sent(1)).toContain('"id":"CB-0099"')
  expect(sent(1)).not.toContain('"id":"CB-0001"')
  now = 100 + MAX_RETENTION_MS
  expect((await findings.get(context)).reviews).toEqual([])
  expect((await findings.get(context)).findings.map((f) => f.id)).toEqual(["CB-0099"])
  expect((await store.get(context)).reviews.map((r) => r.id)).toEqual(["retired"])
  now = 200 + MAX_RETENTION_MS
  expect((await findings.get(context)).findings).toEqual([])
  expect((await store.get(context)).reviews).toEqual([])
})
