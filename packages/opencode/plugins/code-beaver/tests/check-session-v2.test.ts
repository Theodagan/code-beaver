// CheckSession host adapter: explicit launch outcomes and SDK-shaped create input.
import { test } from "bun:test"
import assert from "node:assert/strict"
import { createCheckSession } from "../src/modules/findings/adapters/driven/check-session.adapter"

test("launch creates a child with SDK-shaped input and returns an explicit outcome", async () => {
  const created: unknown[] = []
  const host = {
    session: {
      create: async (input: unknown) => {
        created.push(input)
        return { id: "child-1" }
      },
      get: async ({ sessionID }: { sessionID: string }) =>
        sessionID === "child-1"
          ? { id: "child-1", outcome: undefined }
          : Promise.reject(Object.assign(new Error("missing"), { status: 404 })),
      prompt: async () => undefined,
      interrupt: async () => undefined,
      synthetic: async () => undefined,
    },
  }
  const adapter = createCheckSession(host as never)
  const result = await adapter.launch({
    parentSessionID: "parent",
    agent: "Sherlock",
    location: { directory: "/work/checkout" },
  })
  assert.equal(result.childSessionID, "child-1")
  assert.deepEqual((created[0] as { id: { parentID: string; agent: string; location: { directory: string } } }).id, {
    parentID: "parent",
    agent: "Sherlock",
    title: `Code Beaver Check · parent`,
    location: { directory: "/work/checkout" },
  })
})

test("a host without create returns a bounded reason, never an ambiguous outcome", async () => {
  const adapter = createCheckSession({ session: {} } as never)
  const result = await adapter.launch({
    parentSessionID: "parent",
    agent: "Sherlock",
    location: { directory: "/work/checkout" },
  })
  assert.equal(result.childSessionID, undefined)
  assert.match(result.reason!, /cannot create the reviewer child session/)
})

test("a failing create yields the bounded reason, not a throw", async () => {
  const adapter = createCheckSession({
    session: {
      create: async () => {
        throw new Error("boom")
      },
    },
  } as never)
  const result = await adapter.launch({
    parentSessionID: "parent",
    agent: "Sherlock",
    location: { directory: "/work/checkout" },
  })
  assert.equal(result.childSessionID, undefined)
  assert.match(result.reason!, /Reviews?|launch failed|boom/)
})
