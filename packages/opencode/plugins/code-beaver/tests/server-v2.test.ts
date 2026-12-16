import { describe, expect, test } from "bun:test"
import { registerRpcHandlers } from "../src/hosts/opencode/rpc-handlers"
import { registerReviewTools } from "../src/hosts/opencode/register-tools"
import type { Plugin } from "@opencode/plugin"
import { codeBeaverV2Rpc } from "../contract/code-beaver.mjs"
import { jsonHandlers } from "../src/hosts/opencode/json-rpc"
import {
  wireDeferService as createDeferService,
  wireDispatchService as createDispatchService,
  wireFindingsService as createFindingsService,
  wireMaintenanceService as createMaintenanceService,
  wirePatchService as createPatchService,
  wireReviewService as createReviewService,
} from "../src/main/services"
import { validateRpcOutput } from "./rpc-contract.mjs"
import { checkout, fakeHost, seed } from "./helpers-v2"

describe("replacement server boundary", () => {
  test("dispatch.send starts one child session per finding from the wire shape and dispatch.cancel stops it", async () => {
    const fixture = fakeHost()
    await seed(fixture.storage, checkout.canonicalDirectory, Date.now())
    const services = {
      findings: createFindingsService(fixture.storage),
      dispatch: createDispatchService(fixture.host, fixture.storage),
      patches: createPatchService(fixture.storage),
      defer: createDeferService(fixture.storage),
      reviews: createReviewService(fixture.host, fixture.storage),
      maintenance: createMaintenanceService(fixture.host),
      assertSession: async () => checkout,
      changed: async () => {},
    }
    const handlers = jsonHandlers(registerRpcHandlers(fixture.host, services))
    const record = (await handlers["dispatch.send"]({
      sessionID: "parent",
      actionID: "send-wire-1",
      agent: "build",
      ids: ["CB-0001"],
      expectedVersions: { "CB-0001": 1 },
      confirmed: true,
    })) as { status: string; ids: string[]; agent: string; tasks: { findingId: string }[] }
    expect(record).toMatchObject({ status: "sent", agent: "build", ids: ["CB-0001"] })
    expect(record.tasks.map((task) => task.findingId)).toEqual(["CB-0001"])
    expect(fixture.switches).toEqual([])
    const stopped = (await handlers["dispatch.cancel"]({
      sessionID: "parent",
      dispatchId: (record as unknown as { id: string }).id,
      confirmed: true,
    })) as { tasks: { state: string }[] }
    expect(["cancelled", "done", "failed"]).toContain(stopped.tasks[0]!.state)
  })

  test("review.resolveAndDissolve resolves every open finding in the review, then dissolves it", async () => {
    const fixture = fakeHost()
    const { store } = await seed(fixture.storage)
    const services = {
      findings: createFindingsService(fixture.storage, () => 100),
      reviews: createReviewService(fixture.host, fixture.storage, () => 100),
      maintenance: createMaintenanceService(fixture.host, () => 100),
      assertSession: async () => checkout,
      changed: async () => {},
    }
    const handlers = jsonHandlers(registerRpcHandlers(fixture.host, services as never))
    const before = (await handlers["state.get"]({ sessionID: "parent" })) as {
      revision: number
      reviews: { id: string }[]
      findings: { id: string; state: string }[]
    }
    expect(before.reviews.map((review) => review.id)).toContain("review-1")
    expect(before.findings[0]).toMatchObject({ id: "CB-0001", state: "open" })
    await handlers["review.resolveAndDissolve"]({
      sessionID: "parent",
      expectedRevision: before.revision,
      reviewId: "review-1",
      actionID: "close-out-1",
    })
    const state = await store.get(checkout)
    expect(state.findings[0]).toMatchObject({ id: "CB-0001", state: "fixed" })
    expect(state.findings[0]!.resolution).toMatchObject({ kind: "reported", actor: "user" })
    expect(state.reviews.find((review) => review.id === "review-1")?.dissolvedAt).toBeDefined()
    // Idempotent: a replay of the same close-out finds nothing open and still dissolves cleanly.
    const again = (await handlers["state.get"]({ sessionID: "parent" })) as { revision: number }
    await expect(
      handlers["review.resolveAndDissolve"]({
        sessionID: "parent",
        expectedRevision: again.revision,
        reviewId: "review-1",
        actionID: "close-out-2",
      }),
    ).resolves.toBeDefined()
  })

  test("review.resolveAndDissolve refuses a stale revision before resolving anything", async () => {
    const fixture = fakeHost()
    const { store } = await seed(fixture.storage)
    const services = {
      findings: createFindingsService(fixture.storage, () => 100),
      reviews: createReviewService(fixture.host, fixture.storage, () => 100),
      maintenance: createMaintenanceService(fixture.host, () => 100),
      assertSession: async () => checkout,
      changed: async () => {},
    }
    const handlers = jsonHandlers(registerRpcHandlers(fixture.host, services as never))
    await expect(
      handlers["review.resolveAndDissolve"]({
        sessionID: "parent",
        expectedRevision: 999,
        reviewId: "review-1",
        actionID: "close-out-stale",
      }),
    ).rejects.toThrow("changed")
    const state = await store.get(checkout)
    expect(state.findings[0]!.state).toBe("open")
  })

  test("every declared RPC has a handler; passive output is valid JSON and launches nothing", async () => {
    const fixture = fakeHost()
    // Use current time: handler composition uses the production clock.
    const now = Date.now()
    const { store } = await seed(fixture.storage, checkout.canonicalDirectory, now)
    await store.mutate(checkout, undefined, (state) => {
      state.settings.base = "HEAD"
    })
    const services = {
      findings: createFindingsService(fixture.storage),
      dispatch: createDispatchService(fixture.host, fixture.storage),
      patches: createPatchService(fixture.storage),
      defer: createDeferService(fixture.storage),
      reviews: createReviewService(fixture.host, fixture.storage),
      maintenance: createMaintenanceService(fixture.host),
      assertSession: async (sessionID: string) => {
        if (sessionID === "foreign") throw new Error("Foreign checkout")
        return checkout
      },
      changed: async () => {},
    }
    const handlers = jsonHandlers(registerRpcHandlers(fixture.host, services))
    expect(Object.keys(handlers).sort()).toEqual(Object.keys(codeBeaverV2Rpc.methods).sort())
    const state = await handlers["state.get"]({ sessionID: "parent" })
    validateRpcOutput(codeBeaverV2Rpc, "state.get", state)
    validateRpcOutput(codeBeaverV2Rpc, "settings.get", await handlers["settings.get"]({ sessionID: "parent" }))
    validateRpcOutput(codeBeaverV2Rpc, "dispatch.status", await handlers["dispatch.status"]({ sessionID: "parent" }))
    for (const retired of ["dispatch.agents", "dispatch.start", "dispatch.stop"])
      expect(Object.keys(codeBeaverV2Rpc.methods)).not.toContain(retired)
    const described = validateRpcOutput(codeBeaverV2Rpc, "describe", await handlers.describe({ sessionID: "parent" }))
    expect(described).toEqual({
      id: "code-beaver-v2",
      version: codeBeaverV2Rpc.version,
      capabilities: Object.keys(codeBeaverV2Rpc.methods).filter((name) => name !== "describe"),
    })
    expect(fixture.prompts).toHaveLength(0)
    await expect(handlers["state.get"]({ sessionID: "foreign" })).rejects.toThrow("Foreign")
  })

  test("resolution and review tools enforce ownership; no viewer tools; explain publishing needs the daemon", async () => {
    const fixture = fakeHost()
    const { store } = await seed(fixture.storage)
    const tools = new Map<string, any>()
    const host = {
      ...fixture.host,
      tool: {
        transform: async (callback: (editor: { add: (definition: any) => void }) => void) => {
          callback({
            add: (definition) => {
              tools.set(definition.name, definition)
            },
          })
          return { dispose: async () => {} }
        },
      },
    } as unknown as Plugin.Context
    const events: string[] = []
    await registerReviewTools(host, {
      findings: createFindingsService(fixture.storage, () => 100),
      reviews: createReviewService(host, fixture.storage, () => 100),
      assertSession: async (sessionID) => {
        if (sessionID === "foreign") throw new Error("Foreign checkout")
        return checkout
      },
      changed: async (sessionID) => {
        events.push(sessionID)
      },
    })
    // Plannotator viewers are gone; without a daemon there is no explainer tool either.
    expect(tools.has("code_beaver_browser_status")).toBe(false)
    expect(tools.has("code_beaver_browser_feedback")).toBe(false)
    expect(tools.has("code_beaver_explain_publish")).toBe(false)
    expect(events).toEqual([])
    const before = await store.get(checkout)
    // Resolution reporting is not restricted to one implementer: any agent of this
    // session may report an integrated finding with its own attribution.
    const resolver = tools.get("code_beaver_resolve")!
    const resolved = await resolver.execute(
      {
        expectedCheckoutId: checkout.checkoutId,
        expectedEpoch: 0,
        actionID: "integrated-1",
        findings: [{ findingId: "CB-0001", expectedVersion: 1 }],
      },
      { sessionID: "parent", agent: "Sherlock" },
    )
    expect(JSON.parse(resolved.content).results[0]).toEqual({ findingId: "CB-0001", resolved: true })
    expect((await store.get(checkout)).findings[0].resolution).toEqual({
      kind: "reported",
      actor: "Sherlock (parent)",
      at: 100,
    })
    // A fresh report against a stale version is refused per finding, not silently replayed.
    const stale = await resolver.execute(
      {
        expectedCheckoutId: checkout.checkoutId,
        expectedEpoch: 0,
        actionID: "integrated-2",
        findings: [{ findingId: "CB-0001", expectedVersion: 1 }],
      },
      { sessionID: "parent", agent: "Sherlock" },
    )
    expect(JSON.parse(stale.content).results[0]).toMatchObject({
      resolved: false,
      error: expect.stringContaining("changed"),
    })
    expect((await store.get(checkout)).dispatches).toEqual([])
    expect(fixture.prompts).toEqual([])
    expect(tools.has("code_beaver_fix_complete")).toBe(false)
    const capture = tools.get("code_beaver_review_capture")!
    expect(capture.input.required).toEqual(["scope"])
    const publish = tools.get("code_beaver_review_publish")!
    expect(publish.input.required).toEqual(["requestID", "sourceFingerprint", "report"])
    expect(publish.input.properties.kind).toEqual({ const: "review" })
    expect(tools.has("code_beaver_finding_publish")).toBe(false)
  })
})
