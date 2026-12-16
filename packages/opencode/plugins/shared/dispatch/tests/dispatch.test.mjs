import assert from "node:assert/strict"
import { test } from "node:test"
import { canTransition, createGate, createRunner, finalText, formatModel, isTerminal, parseModel, subagentNotice } from "../index.mjs"

const tick = () => new Promise((resolve) => setImmediate(resolve))

test("state machine allows only forward transitions and terminals are final", () => {
  assert.ok(canTransition("pending", "running"))
  assert.ok(canTransition("running", "waiting"))
  assert.ok(canTransition("waiting", "done"))
  assert.ok(!canTransition("done", "running"))
  assert.ok(!canTransition("pending", "done"))
  assert.ok(isTerminal("failed") && isTerminal("cancelled") && !isTerminal("waiting"))
})

test("model references round-trip and reject malformed input", () => {
  assert.deepEqual(parseModel("opencode-go/claude-haiku-5-5#fast"), { providerID: "opencode-go", id: "claude-haiku-5-5", variant: "fast" })
  assert.equal(formatModel({ providerID: "a", id: "b/c", variant: "v" }), "a/b/c#v")
  assert.throws(() => parseModel("nomodel"))
  assert.throws(() => parseModel("/x"))
})

test("gate caps concurrency and serializes equal keys", async () => {
  const gate = createGate({ limit: 2 })
  const a = await gate.acquire(["f.ts"])
  let secondSame = false
  const same = gate.acquire(["f.ts"]).then((release) => ((secondSame = true), release))
  const other = await gate.acquire(["g.ts"])
  await tick()
  assert.equal(secondSame, false)
  let third = false
  const thirdP = gate.acquire(["h.ts"]).then((release) => ((third = true), release))
  await tick()
  assert.equal(third, false, "limit reached")
  a()
  await tick()
  assert.equal(secondSame, true)
  other()
  const r3 = await thirdP
  r3()
  ;(await same)()
  assert.equal(gate.active, 0)
})

test("gate: aborting a waiter frees nothing and rejects", async () => {
  const gate = createGate({ limit: 1 })
  const hold = await gate.acquire(["x"])
  const controller = new AbortController()
  const waiter = gate.acquire(["y"], controller.signal)
  controller.abort()
  await assert.rejects(waiter, { name: "AbortError" })
  assert.equal(gate.waiting, 0)
  hold()
  assert.equal(gate.active, 0)
})

test("gate: no deadlock across random multi-key tasks", async () => {
  const gate = createGate({ limit: 3 })
  const keys = ["a", "b", "c", "d"]
  let seed = 7
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
  const jobs = Array.from({ length: 100 }, () => {
    const mine = keys.filter(() => rand() < 0.5)
    return gate.acquire(mine).then(async (release) => {
      await tick()
      release()
    })
  })
  await Promise.all(jobs)
  assert.equal(gate.active, 0)
})

test("the notice carries the host's subagent metadata", () => {
  const notice = subagentNotice({ childID: "ses_1", agent: "build", state: "done", description: 'Fix "CB-1"', text: "ok" })
  assert.deepEqual(notice.metadata, { source: "subagent", childID: "ses_1", agent: "build", state: "completed" })
  assert.equal(notice.description, 'Fix "CB-1"')
  assert.match(notice.text, /^<subagent sessionID="ses_1" state="completed" description="Fix 'CB-1'">\nok\n<\/subagent>$/)
  assert.equal(subagentNotice({ childID: "c", agent: "a", state: "failed", description: "d" }).metadata.state, "error")
})

test("finalText reads the last assistant text part", () => {
  const messages = [
    { type: "assistant", content: [{ type: "text", text: "first" }] },
    { type: "user", text: "ignored" },
    { type: "assistant", content: [{ type: "reasoning", text: "" }, { type: "text", text: "pong" }] },
  ]
  assert.equal(finalText(messages), "pong")
  assert.equal(finalText({ messages }), "pong")
  assert.equal(finalText(undefined), "")
})

function fakeSession(overrides = {}) {
  const calls = []
  let n = 0
  const session = {
    calls,
    async create(input) {
      calls.push(["create", input])
      return { id: `child_${++n}` }
    },
    async prompt(input) {
      calls.push(["prompt", input])
    },
    async wait(input) {
      calls.push(["wait", input])
      await overrides.waitGate
    },
    async get() {
      return { outcome: overrides.outcome ?? "succeeded" }
    },
    async context() {
      return [{ type: "assistant", content: [{ type: "text", text: "pong" }] }]
    },
    async interrupt(input) {
      calls.push(["interrupt", input])
      overrides.release?.()
    },
    async synthetic(input) {
      calls.push(["synthetic", input])
    },
  }
  return session
}

test("start returns at once, creates the child with the pins, prompts with steer, and notices the parent without resuming it", async () => {
  const session = fakeSession()
  const runner = createRunner({ session })
  const handle = runner.start({
    parentSessionID: "parent",
    agent: "build",
    model: "opencode-go/claude-haiku-5-5#fast",
    title: "Fix CB-1",
    prompt: "do it",
    resources: ["src/a.ts"],
  })
  assert.equal(await handle.started, "child_1")
  const result = await handle.done
  assert.deepEqual(result, { status: "done", childID: "child_1", text: "pong" })
  const names = session.calls.map(([name]) => name)
  assert.deepEqual(names, ["create", "synthetic", "prompt", "wait", "synthetic"])
  assert.deepEqual(session.calls[0][1].model, { providerID: "opencode-go", id: "claude-haiku-5-5", variant: "fast" })
  assert.equal(session.calls[0][1].parentID, "parent")
  assert.equal(session.calls[2][1].delivery, "steer")
  const started = session.calls[1][1]
  assert.equal(started.sessionID, "parent")
  assert.equal(started.resume, false)
  assert.equal(started.metadata.source, "subagent")
  assert.equal(started.metadata.state, "running")
  const note = session.calls[4][1]
  assert.equal(note.sessionID, "parent")
  assert.equal(note.resume, false)
  assert.equal(note.metadata.source, "subagent")
  assert.equal(note.metadata.state, "completed")
})

test("a failed or interrupted child maps to failed or cancelled", async () => {
  for (const [outcome, status] of [["failed", "failed"], ["interrupted", "cancelled"]]) {
    const runner = createRunner({ session: fakeSession({ outcome }) })
    const result = await runner.start({ parentSessionID: "p", agent: "a", title: "t", prompt: "p" }).done
    assert.equal(result.status, status)
  }
})

test("a create failure fails the task without a notice; cancel before start never creates a child", async () => {
  const session = fakeSession()
  session.create = async () => {
    throw new Error("boom")
  }
  const failed = await createRunner({ session }).start({ parentSessionID: "p", agent: "a", title: "t", prompt: "p" }).done
  assert.equal(failed.status, "failed")
  assert.match(failed.error, /boom/)
  assert.ok(!session.calls.some(([name]) => name === "synthetic"))

  const gate = createGate({ limit: 1 })
  const hold = await gate.acquire([])
  const second = fakeSession()
  const handle = createRunner({ session: second, gate }).start({ parentSessionID: "p", agent: "a", title: "t", prompt: "p" })
  await handle.cancel()
  assert.equal((await handle.done).status, "cancelled")
  assert.equal(second.calls.length, 0)
  hold()
})

test("cancel interrupts a running child without resuming and ends cancelled", async () => {
  let release
  const waitGate = new Promise((resolve) => (release = resolve))
  const session = fakeSession({ waitGate, release, outcome: "interrupted" })
  const handle = createRunner({ session }).start({ parentSessionID: "p", agent: "a", title: "t", prompt: "p" })
  await handle.started
  await handle.cancel()
  const result = await handle.done
  assert.equal(result.status, "cancelled")
  assert.deepEqual(session.calls.find(([name]) => name === "interrupt")[1], { sessionID: "child_1", resume: false })
})

test("the gate holds same-resource tasks one at a time", async () => {
  let release
  const waitGate = new Promise((resolve) => (release = resolve))
  const session = fakeSession({ waitGate })
  const runner = createRunner({ session, gate: createGate({ limit: 2 }) })
  const one = runner.start({ parentSessionID: "p", agent: "a", title: "1", prompt: "p", resources: ["f"] })
  const two = runner.start({ parentSessionID: "p", agent: "a", title: "2", prompt: "p", resources: ["f"] })
  await one.started
  await tick()
  assert.equal(session.calls.filter(([name]) => name === "create").length, 1)
  release()
  await one.done
  await two.done
  assert.equal(session.calls.filter(([name]) => name === "create").length, 2)
})

test("authorize runs after the gate and before any child; a throw fails the task with no child and no notice", async () => {
  const session = fakeSession()
  let ran = false
  const result = await createRunner({ session }).start({
    parentSessionID: "p",
    agent: "a",
    title: "t",
    prompt: "p",
    async authorize() {
      ran = true
      throw new Error("stale_finding")
    },
  }).done
  assert.equal(ran, true)
  assert.equal(result.status, "failed")
  assert.match(result.error, /stale_finding/)
  assert.equal(session.calls.length, 0)
})
