import { expect, test } from "bun:test"
import type { Context } from "@opencode/plugin/tui/context"
import { codeBeaverV2Rpc } from "../contract/code-beaver.mjs"
import { sessionRpc } from "../src/ui/state/rpc-client"
import { errorMessage } from "../src/ui/shared/error-message"

test("every TUI RPC targets the request session checkout, never the launch location", async () => {
  const calls: { method: string; input: unknown; options: unknown }[] = []
  const sessions = new Map([
    ["parent", { id: "parent", location: { directory: "/work/session-checkout" } }],
    ["other", { id: "other", location: { directory: "/work/other-checkout" } }],
  ])
  const events = { on() {} }
  const remote = Object.fromEntries(
    Object.keys(codeBeaverV2Rpc.methods).map((method) => [
      method,
      async (input: unknown, options: unknown) => {
        calls.push({ method, input, options })
        return {}
      },
    ]),
  )
  const ctx = {
    location: { directory: "/wrong-launch-location" },
    client: {
      rpc: () => ({ ...remote, events }),
      session: {
        get: async () => {
          throw new Error("Unexpected lookup")
        },
      },
    },
    data: { session: { get: (id: string) => sessions.get(id) } },
  } as unknown as Context
  const rpc = sessionRpc(ctx)
  for (const name of Object.keys(codeBeaverV2Rpc.methods)) {
    await rpc[name as keyof typeof codeBeaverV2Rpc.methods]({ sessionID: "parent" })
    expect(calls.at(-1)?.options).toEqual({ location: { directory: "/work/session-checkout" } })
  }
  expect(rpc.events).toBe(events)
  await rpc["state.get"]({ sessionID: "other" })
  expect(calls.at(-1)?.options).toEqual({ location: { directory: "/work/other-checkout" } })
  sessions.set("parent", { id: "parent", location: { directory: "/work/moved-checkout" } })
  await rpc["state.get"]({ sessionID: "parent" })
  expect(calls.at(-1)?.options).toEqual({ location: { directory: "/work/moved-checkout" } })
})

test("missing session metadata is fetched explicitly, not guessed from the launch directory", async () => {
  const lookups: unknown[] = []
  const calls: unknown[] = []
  let directory: string | undefined = "/work/session-checkout"
  const ctx = {
    client: {
      rpc: () => ({
        "state.get": async (_: unknown, options: unknown) => {
          calls.push(options)
          return {}
        },
        events: {},
      }),
      session: {
        get: async (input: unknown) => {
          lookups.push(input)
          return { location: { directory } }
        },
      },
    },
    data: { session: { get() {} } },
  } as unknown as Context
  const rpc = sessionRpc(ctx)
  await rpc["state.get"]({ sessionID: "parent" })
  expect(lookups).toEqual([{ sessionID: "parent" }])
  expect(calls).toEqual([{ location: { directory: "/work/session-checkout" } }])
  directory = undefined
  await expect(rpc["state.get"]({ sessionID: "parent" })).rejects.toThrow("Session checkout is unavailable")
  expect(calls).toHaveLength(1)
})

test("plain SDK errors keep their message without dumping arbitrary object fields", () => {
  expect(errorMessage({ type: "rpc.internal", message: "RPC call failed" })).toBe("RPC call failed")
  expect(errorMessage(new Error("Unavailable"))).toBe("Unavailable")
  expect(errorMessage("Connection failed")).toBe("Connection failed")
  expect(errorMessage({ secret: "must not appear" })).toBe("Code Beaver request failed")
})

test("Plannotator viewers are gone from the contract; explain.brief replaces them", () => {
  expect(codeBeaverV2Rpc.methods["browser.start" as keyof typeof codeBeaverV2Rpc.methods]).toBeUndefined()
  expect(codeBeaverV2Rpc.methods["dependencies.check" as keyof typeof codeBeaverV2Rpc.methods]).toBeUndefined()
  expect(codeBeaverV2Rpc.methods["explain.brief"]).toBeDefined()
})
