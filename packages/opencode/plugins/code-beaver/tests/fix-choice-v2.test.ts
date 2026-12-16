import { describe, expect, test } from "bun:test"
import { wireFindingsService as createFindingsService } from "../src/main/services"
import { registerRpcHandlers } from "../src/hosts/opencode/rpc-handlers"
import { jsonHandlers } from "../src/hosts/opencode/json-rpc"
import { codeBeaverV2Rpc } from "../contract/code-beaver.mjs"
import { checkout, fakeHost, seed } from "./helpers-v2"

describe("per-finding fix choice", () => {
  test("defaults to recommended; saving new steering selects it; clearing falls back", async () => {
    const fixture = fakeHost()
    const { store } = await seed(fixture.storage)
    const findings = createFindingsService(store, () => 100)
    expect((await store.get(checkout)).findings[0]).toMatchObject({ fixChoice: "recommended", version: 1 })
    let state = await store.get(checkout)
    const steered = await findings.setDirective(checkout, "CB-0001", state.revision, {
      kind: "custom",
      text: "Keep the API",
    })
    expect(steered.finding).toMatchObject({ fixChoice: "steering", version: 2 })
    // An explicit "recommended" survives re-saving the same steering text.
    await findings.setFixChoice(checkout, { findingId: "CB-0001", choice: "recommended", expectedVersion: 2 })
    state = await store.get(checkout)
    const resaved = await findings.setDirective(checkout, "CB-0001", state.revision, {
      kind: "custom",
      text: "Keep the API",
    })
    expect(resaved.finding).toMatchObject({ fixChoice: "recommended", directive: { text: "Keep the API" } })
    state = await store.get(checkout)
    await findings.setFixChoice(checkout, { findingId: "CB-0001", choice: "steering", expectedVersion: 3 })
    state = await store.get(checkout)
    const cleared = await findings.setDirective(checkout, "CB-0001", state.revision, { kind: "custom", text: "" })
    expect(cleared.finding.fixChoice).toBe("recommended")
    expect(cleared.finding.directive).toBeUndefined()
  })

  test("finding.fixChoice is version-guarded, open-only and bumps the version only on change", async () => {
    const fixture = fakeHost()
    const { store } = await seed(fixture.storage)
    const findings = createFindingsService(store, () => 100)
    const handlers = jsonHandlers(
      registerRpcHandlers(fixture.host, {
        findings,
        assertSession: async () => checkout,
        changed: async () => undefined,
        maintenance: { assertLegacySettled: async () => undefined },
      } as never),
    )
    expect(Object.keys(codeBeaverV2Rpc.methods)).toContain("finding.fixChoice")
    const call = (choice: string, expectedVersion: number) =>
      handlers["finding.fixChoice"]({ sessionID: "parent", findingId: "CB-0001", choice, expectedVersion })
    await expect(call("steering", 9)).rejects.toThrow("changed")
    const result = await call("steering", 1)
    expect(result.finding).toMatchObject({ fixChoice: "steering", version: 2 })
    expect((await call("steering", 2)).finding.version).toBe(2)
    await expect(call("other", 2)).rejects.toThrow("recommended or steering")
    await store.mutate(checkout, undefined, (state) => {
      state.findings[0]!.state = "ignored"
    })
    await expect(call("recommended", 2)).rejects.toThrow("open")
  })
})
