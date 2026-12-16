import { expect, test } from "bun:test"
import { createFindingsService } from "../src/modules/findings/application/findings-service"
import { surfaceFixture } from "./surface-fixtures-v2"

test("user-reported resolution attributes the user once and never touches ignored/deferred findings", async () => {
  const f = await surfaceFixture()
  const service = createFindingsService({ store: f.store }, f.now)
  await f.store.mutate(f.checkout, undefined, (state) => {
    state.findings[1].state = "ignored"
  })
  const input = (findingId: string, version: number, actionID: string) => ({
    expectedCheckoutId: f.checkout.checkoutId,
    expectedEpoch: 0,
    actionID,
    findings: [{ findingId, expectedVersion: version }],
  })
  const user = await service.reportResolved(
    f.checkout,
    input("CB-0001", 1, "ui-confirm"),
    "user",
    "User-reported resolution; not reviewer-checked",
  )
  expect(user.results[0]).toMatchObject({ resolved: true })
  const state = await f.store.get(f.checkout)
  expect(state.findings[0].resolution).toEqual({ kind: "reported", actor: "user", at: 100 })
  expect(state.findings[0].history.at(-1)!.reason).toContain("User-reported")
  // Harmless replay does not duplicate history or regress the assessment.
  const versions = state.findings[0].version
  const historyLength = state.findings[0].history.length
  await service.reportResolved(
    f.checkout,
    input("CB-0001", 1, "ui-confirm"),
    "user",
    "User-reported resolution; not reviewer-checked",
  )
  const replays = await f.store.get(f.checkout)
  expect(replays.findings[0].version).toBe(versions)
  expect(replays.findings[0].history.length).toBe(historyLength)
  // Ignored findings require user triage through the disposition path, not resolution.
  const refused = await service.reportResolved(f.checkout, input("CB-0002", 1, "ui-confirm-2"), "user")
  expect(refused.results[0]).toMatchObject({ resolved: false, error: expect.stringContaining("Ignored/deferred") })
})

test("reported resolution needs no notes or fabricated verification; retries are harmless and batches independent", async () => {
  const f = await surfaceFixture()
  const service = createFindingsService({ store: f.store }, f.now)
  await f.store.mutate(f.checkout, undefined, (state) => {
    state.findings[1].state = "ignored"
    state.findings[2].state = "deferred"
  })
  const input = {
    expectedCheckoutId: f.checkout.checkoutId,
    expectedEpoch: 0,
    actionID: "integrated",
    findings: [1, 2, 3].map((id) => ({ findingId: `CB-000${id}`, expectedVersion: 1 })),
  }
  const result = await service.reportResolved(f.checkout, input, "Build (parent)")
  expect(result.results.map((r) => r.resolved)).toEqual([true, false, false])
  const state = await f.store.get(f.checkout)
  expect(state.findings[0].resolution).toEqual({ kind: "reported", actor: "Build (parent)", at: 100 })
  expect(state.findings[0].history.at(-1)).not.toHaveProperty("evidence")
  expect(state.reviews[0].findings[0].state).toBe("open")
  await service.reportResolved(f.checkout, input, "Build (parent)")
  expect((await f.store.get(f.checkout)).findings[0].version).toBe(2)
  const stale = await service.reportResolved(f.checkout, { ...input, actionID: "new" }, "Build (parent)")
  expect(stale.results[0].error).toContain("changed")
  await expect(service.reportResolved(f.checkout, { ...input, expectedCheckoutId: "other" }, "Build")).rejects.toThrow(
    "Branch",
  )
  await f.store.purge(f.checkout, true)
  expect((await service.reportResolved(f.checkout, input, "Build")).results[0].error).toContain("reset")
})
