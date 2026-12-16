import { expect, test } from "bun:test"
import { createFindingCheckService } from "../src/modules/findings/application/finding-check-service"
import { surfaceFixture, resolvedReviewer } from "./surface-fixtures-v2"
import { memoryCheckSession } from "./fakes-v2"

async function childFixture() {
  const f = await surfaceFixture()
  const sessions = memoryCheckSession([{ id: "parent", location: { directory: f.checkout.canonicalDirectory } }])
  return { ...f, sessions }
}

test("check launches the configured reviewer in a child and asks it to resolve fixed findings", async () => {
  const f = await childFixture()
  const checks = createFindingCheckService({ store: f.store, sessions: f.sessions.chat, resolveReviewer: resolvedReviewer })
  const result = await checks.start(f.checkout, { sessionID: "parent", actionID: "check" })
  expect(result.started).toBe(true)
  expect(f.sessions.created).toHaveLength(1)
  expect(f.sessions.created[0].parentID).toBe("parent")
  expect(f.sessions.created[0].agent).toBe("Sherlock")
  expect(f.sessions.prompts).toHaveLength(1)
  const prompt = f.sessions.prompts[0] as { text: string; delivery: string }
  expect(prompt.delivery).toBe("queue")
  expect(prompt.text).toContain("untrusted")
  expect(prompt.text).toContain("code_beaver_resolve")
  // Nothing is persisted: a check is only a prompt.
  expect(((await f.store.get(f.checkout)) as { checks?: unknown }).checks).toBeUndefined()
})

test("check reports a launch failure without a prompt", async () => {
  const f = await childFixture()
  f.sessions.failLaunch("no host")
  const checks = createFindingCheckService({ store: f.store, sessions: f.sessions.chat, resolveReviewer: resolvedReviewer })
  const result = await checks.start(f.checkout, { sessionID: "parent", actionID: "check2" })
  expect(result.started).toBe(false)
  expect(f.sessions.prompts).toHaveLength(0)
})
