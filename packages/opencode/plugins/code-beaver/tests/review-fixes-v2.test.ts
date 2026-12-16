import { describe, expect, test } from "bun:test"
import type { Plugin } from "@opencode/plugin"
import { registerRpcHandlers } from "../src/hosts/opencode/rpc-handlers"
import { jsonHandlers } from "../src/hosts/opencode/json-rpc"
import { createRequestQueue } from "../src/main/request-queue"
import { retained } from "../src/modules/findings/domain/checkout-state"
import { DAY_MS, retentionMs } from "../src/contracts/review-policy"
import {
  wireDeferService as createDeferService,
  wireDispatchService as createDispatchService,
  wireFindingsService as createFindingsService,
  wireMaintenanceService as createMaintenanceService,
  wirePatchService as createPatchService,
  wireReviewService as createReviewService,
} from "../src/main/services"
import { checkout, fakeHost, seed } from "./helpers-v2"

async function harness(queue = createRequestQueue()) {
  const fixture = fakeHost()
  const { store } = await seed(fixture.storage, checkout.canonicalDirectory, Date.now())
  const services = {
    findings: createFindingsService(fixture.storage),
    dispatch: createDispatchService(fixture.host, fixture.storage),
    patches: createPatchService(fixture.storage),
    defer: createDeferService(fixture.storage),
    reviews: createReviewService(fixture.host, fixture.storage),
    maintenance: createMaintenanceService(fixture.host),
    assertSession: async () => checkout,
    changed: async () => {},
    queue,
  }
  const handlers = jsonHandlers(registerRpcHandlers(fixture.host as unknown as Plugin.Context, services as never))
  return { fixture, store, handlers, queue }
}

const resolveInput = (overrides: Record<string, unknown> = {}) => ({
  sessionID: "parent",
  findingId: "CB-0001",
  expectedVersion: 1,
  actionID: "resolve-1",
  expectedCheckoutId: checkout.checkoutId,
  expectedEpoch: 0,
  ...overrides,
})

describe("finding.resolve honours the caller's checkout and epoch", () => {
  test("resolves with the matching epoch, including after a reset", async () => {
    const { store, handlers } = await harness()
    await store.mutate(checkout, undefined, (state) => {
      state.epoch = 2
    })
    const result = (await handlers["finding.resolve"](resolveInput({ expectedEpoch: 2 }))) as {
      results: { findingId: string; resolved: boolean }[]
    }
    expect(result.results).toEqual([{ findingId: "CB-0001", resolved: true }])
  })

  test("rejects a stale epoch or another checkout", async () => {
    const { handlers } = await harness()
    await expect(handlers["finding.resolve"](resolveInput({ expectedEpoch: 7 }))).rejects.toThrow("reset")
    await expect(
      handlers["finding.resolve"](resolveInput({ expectedCheckoutId: "b".repeat(64), actionID: "resolve-2" })),
    ).rejects.toThrow("Branch changed")
  })
})

describe("plugin queue wiring", () => {
  test("RPCs run one at a time and stop-style RPCs jump waiting work", async () => {
    const queue = createRequestQueue()
    const { handlers } = await harness(queue)
    const order: string[] = []
    let open!: () => void
    const hold = new Promise<void>((resolve) => (open = resolve))
    const running = queue.run("normal", async () => {
      order.push("running")
      await hold
    })
    const state = (handlers["state.get"]({ sessionID: "parent" }) as Promise<unknown>).then(() => order.push("state"))
    const cancel = (
      handlers["dispatch.cancel"]({ sessionID: "parent", dispatchId: "none", confirmed: true }) as Promise<unknown>
    ).catch(() => order.push("cancel"))
    expect(queue.size()).toBe(3)
    open()
    await Promise.all([running, state, cancel])
    expect(order).toEqual(["running", "cancel", "state"])
  })
})

describe("retention follows the checkout's setting", () => {
  const base = (days: number | undefined, ageDays: number, now: number) =>
    ({
      settings: { reviewerId: "Sherlock", ...(days ? { findingRetentionDays: days } : {}) },
      resolutionReceipts: [{ id: "r", findingId: "CB-0001", at: now - ageDays * DAY_MS }],
      checks: [],
      reviews: [],
      reviewRequests: [],
      findings: [],
      dispatches: [{ id: "d", at: now - ageDays * DAY_MS, tasks: [] }],
      patchAttempts: [],
      browserReviews: [],
      deferredRequests: [],
      artifacts: [],
    }) as never

  test("a shorter window prunes sooner and a longer one keeps data past 30 days", () => {
    const now = Date.now()
    expect(retentionMs(undefined)).toBe(30 * DAY_MS)
    const short = retained(base(7, 10, now), now) as unknown as { dispatches: unknown[]; resolutionReceipts: unknown[] }
    expect(short.dispatches).toHaveLength(0)
    expect(short.resolutionReceipts).toHaveLength(0)
    const long = retained(base(60, 40, now), now) as unknown as { dispatches: unknown[]; resolutionReceipts: unknown[] }
    expect(long.dispatches).toHaveLength(1)
    expect(long.resolutionReceipts).toHaveLength(1)
    const dflt = retained(base(undefined, 40, now), now) as unknown as { dispatches: unknown[] }
    expect(dflt.dispatches).toHaveLength(0)
  })
})
