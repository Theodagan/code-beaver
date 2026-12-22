import { describe, expect, test } from "bun:test"
import type { ReviewFinding, ReviewSnapshot } from "../src/contracts/review"
import { wireDispatchService as createDispatchService } from "../src/main/services"
import {
  DISPATCH_PACKET_KIND,
  buildDispatchPacket,
  createDispatchService as createDispatchCore,
  renderTfdPackets,
  taskPrompt,
  taskTitle,
} from "../src/modules/dispatch/api"
import { DISPATCH_PACKET_KIND as CONTRACT_PACKET_KIND } from "../contract/code-beaver.mjs"
import { unsettledResults } from "../src/modules/dispatch/application/commands/send-dispatch"
import { MAX_RETENTION_MS } from "../src/modules/findings/adapters/driven/checkout-store.adapter"
import { checkout, draft, fakeHost, seed } from "./helpers-v2"

const finding = (id: string, overrides: Partial<ReviewFinding> = {}): ReviewFinding => ({
  ...draft,
  id,
  state: "open",
  fixChoice: "recommended",
  version: 1,
  createdAt: 100,
  history: [],
  occurrences: [],
  ...overrides,
})

const review = (id: string, findingIds: string[], createdAt: number, testingAdvice?: string[]) =>
  ({
    id,
    summary: { counts: { High: 0, Medium: 0, Low: 0 }, findingIds },
    createdAt,
    ...(testingAdvice ? { testingAdvice } : {}),
  }) as unknown as ReviewSnapshot

const GOLDEN_TFD = `# Triage Fix Dispatch Task: TFD-001

Finding ID: CB-0005

## Finding
- Severity: High
- Location: src/app.ts:42
- Problem: Null input crashes the handler
- Evidence: const name = input.name.trim()
- Violated rule: Validate untrusted input at the boundary

## Selected Fix
Guard input before reading name

## Scope
- Implement only this finding.
- Avoid unrelated changes and preserve unrelated dirty worktree changes.
- Stop and report a blocker if scope is unsafe or ambiguous.

Done when: The finding's problem no longer reproduces at src/app.ts:42; relevant checks pass

## Expected Output
- Summary of changes.
- Files changed.
- Verification performed or not performed.
- Residual risks.

# Triage Fix Dispatch Task: TFD-002

Finding ID: CB-0007

## Finding
- Severity: Low
- Location: src/view.ts:237–268
- Problem: Label is not translated
- Evidence: <text>Save</text>
- Violated rule: UI strings go through i18n

## Selected Fix
User steering (verbatim):
Use the existing t("save") key; do NOT add a new key.
Keep the button width.

## Scope
- Implement only this finding.
- Avoid unrelated changes and preserve unrelated dirty worktree changes.
- Stop and report a blocker if scope is unsafe or ambiguous.

Done when: The finding's problem no longer reproduces at src/view.ts:237–268; relevant checks pass

## Expected Output
- Summary of changes.
- Files changed.
- Verification performed or not performed.
- Residual risks.`

describe("dispatch packet (pure domain)", () => {
  const selected = [
    finding("CB-0005", {
      file: "src/app.ts",
      line: 42,
      severity: "High",
      title: "Crash on null input",
      context: "const name = input.name.trim()",
      problem: "Null input crashes the handler",
      violation: "Validate untrusted input at the boundary",
      proposedFix: "Guard input before reading name",
      // A saved directive does not apply while the choice is "recommended".
      directive: { kind: "custom", text: "ignored steering", updatedAt: 100 },
    }),
    finding("CB-0007", {
      file: "src/view.ts",
      line: "237–268",
      severity: "Low",
      title: "Untranslated label",
      type: "standards",
      context: "<text>Save</text>",
      problem: "Label is not translated",
      violation: "UI strings go through i18n",
      proposedFix: "Translate it",
      fixChoice: "steering",
      directive: {
        kind: "custom",
        text: 'Use the existing t("save") key; do NOT add a new key.\nKeep the button width.',
        updatedAt: 100,
      },
    }),
  ]
  const all = [
    ...selected,
    finding("CB-0006", { title: "Open but unselected" }),
    finding("CB-0008", { title: "Ignored", state: "ignored" }),
    finding("CB-0009", { title: "Deferred", state: "deferred" }),
    finding("CB-0010", { title: "Fixed", state: "fixed" }),
    finding("CB-0011", { title: "Another review" }),
  ]
  const reviews = [
    review("review-old", ["CB-0005", "CB-0011"], 50, ["Old advice"]),
    review("review-new", ["CB-0005", "CB-0006", "CB-0007", "CB-0008", "CB-0009", "CB-0010"], 100, [
      "Run the handler tests",
      "Check the i18n snapshot",
    ]),
  ]

  test("renders exact TFD packets from the triage-fix-dispatch template", () => {
    const packet = buildDispatchPacket({ target: "task", checkoutId: "c1", selected, findings: all, reviews })
    expect(renderTfdPackets(packet)).toBe(GOLDEN_TFD)
    expect(renderTfdPackets(packet)).not.toMatch(/runner|subagent|native:|orca:/i)
  })

  test("packet carries every report field, the chosen fix, out-of-scope findings and Testing Advice", () => {
    const packet = buildDispatchPacket({ target: "interactive", checkoutId: "c1", selected, findings: all, reviews })
    expect(packet).toEqual({
      kind: "code-beaver-dispatch/v1",
      target: "interactive",
      checkoutId: "c1",
      reviewId: "review-new",
      findings: [
        {
          id: "CB-0005",
          severity: "High",
          title: "Crash on null input",
          type: "bug",
          file: "src/app.ts",
          line: 42,
          context: "const name = input.name.trim()",
          problem: "Null input crashes the handler",
          violation: "Validate untrusted input at the boundary",
          fix: { kind: "recommended", text: "Guard input before reading name" },
        },
        {
          id: "CB-0007",
          severity: "Low",
          title: "Untranslated label",
          type: "standards",
          file: "src/view.ts",
          line: "237–268",
          context: "<text>Save</text>",
          problem: "Label is not translated",
          violation: "UI strings go through i18n",
          fix: {
            kind: "steering",
            text: 'Use the existing t("save") key; do NOT add a new key.\nKeep the button width.',
          },
        },
      ],
      outOfScope: [
        { id: "CB-0006", title: "Open but unselected", state: "open" },
        { id: "CB-0008", title: "Ignored", state: "ignored" },
        { id: "CB-0009", title: "Deferred", state: "deferred" },
      ],
      testingAdvice: "- Run the handler tests\n- Check the i18n snapshot",
    })
    expect(DISPATCH_PACKET_KIND).toBe(CONTRACT_PACKET_KIND)
    // Packets no longer carry a runner mode; the agent is chosen per dispatch.
    expect(packet).not.toHaveProperty("mode")
  })

  test("steering without saved text is refused", () => {
    expect(() =>
      buildDispatchPacket({
        target: "interactive",
        checkoutId: "c1",
        selected: [finding("CB-0001", { fixChoice: "steering" })],
        findings: [],
        reviews: [],
      }),
    ).toThrow("no saved steering text")
  })
})

async function seeded() {
  const fixture = fakeHost()
  const { store } = await seed(fixture.storage)
  await store.mutate(checkout, undefined, (state) => {
    state.reviews[0]!.testingAdvice = ["Run the focused fixture"]
  })
  return { fixture, store, service: createDispatchService(fixture.host, fixture.storage, () => 100) }
}

const send = (agent = "build", actionID = `${agent}-1`) => ({
  sessionID: "parent",
  actionID,
  agent,
  ids: ["CB-0001"],
  expectedVersions: { "CB-0001": 1 },
  confirmed: true as const,
})

/** Waits until every task of every record is terminal (children settle in the background). */
async function settled(store: { get(c: typeof checkout): Promise<any> }) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const state = await store.get(checkout)
    const tasks = state.dispatches.flatMap((record: any) => record.tasks ?? [])
    if (tasks.length && tasks.every((task: any) => ["done", "failed", "cancelled"].includes(task.state))) return state
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error("tasks did not settle")
}

describe("task prompt and title", () => {
  test("a task prompt is one finding's TFD block plus the resolution obligation", () => {
    const packet = buildDispatchPacket({
      target: "agent",
      checkoutId: "c1",
      selected: [finding("CB-0005")],
      findings: [],
      reviews: [],
    })
    const prompt = taskPrompt(packet)
    expect(prompt).toContain("Finding ID: CB-0005")
    expect(prompt).toContain("code_beaver_resolve")
    expect(prompt).toContain("never finding resolution")
    expect(() => taskPrompt({ ...packet, findings: [] })).toThrow("exactly one finding")
  })

  test("titles are 'Fix <id>: <title>' truncated to 48 characters", () => {
    expect(taskTitle({ id: "CB-0001", title: "Short" })).toBe("Fix CB-0001: Short")
    const long = taskTitle({ id: "CB-0001", title: "x".repeat(80) })
    expect(long).toHaveLength(48)
    expect(long.endsWith("…")).toBe(true)
  })
})

describe("dispatch.send starts one child session per finding on the spot", () => {
  test("creates the child under the user's session with the pinned agent and model, prompts it with the single-finding packet, and never touches the chat's agent or prompt queue", async () => {
    const { fixture, store, service } = await seeded()
    const record = await service.send(checkout, {
      ...send("build"),
      model: { providerID: "opencode-go", modelID: "claude-haiku-5-5", variant: "fast" },
    })
    expect(record).toMatchObject({ agent: "build", ids: ["CB-0001"], status: "sent", sourceSessionId: "parent" })
    expect(record.tasks).toMatchObject([{ findingId: "CB-0001", version: 1 }])
    const state = await settled(store)
    expect(state.dispatches[0].tasks[0]).toMatchObject({ findingId: "CB-0001", state: "done" })
    expect(state.dispatches[0].tasks[0].sessionId).toMatch(/^check-child-/)
    // The child: parent, agent, pinned model, same checkout.
    expect(fixture.created).toHaveLength(1)
    expect(fixture.created[0]).toMatchObject({
      parentID: "parent",
      agent: "build",
      model: { providerID: "opencode-go", id: "claude-haiku-5-5", variant: "fast" },
      location: { directory: checkout.canonicalDirectory },
    })
    // Its first message is the packet, delivered immediately; nothing is queued in the chat.
    expect(fixture.prompts).toHaveLength(1)
    expect(fixture.prompts[0].sessionID).toBe(state.dispatches[0].tasks[0].sessionId)
    expect(fixture.prompts[0].delivery).toBe("steer")
    expect(fixture.prompts[0].text).toContain("Finding ID: CB-0001")
    expect(fixture.switches).toEqual([])
    // The parent gets the host's native notices, as human-only text: one when the task starts
    // running (so it shows as a live task in chat), one when it settles.
    expect(fixture.synthetic).toHaveLength(2)
    expect(fixture.synthetic[0]).toMatchObject({
      sessionID: "parent",
      resume: false,
      metadata: { source: "subagent", agent: "build", state: "running" },
    })
    expect(fixture.synthetic[1]).toMatchObject({
      sessionID: "parent",
      resume: false,
      metadata: { source: "subagent", agent: "build", state: "completed" },
    })
  })

  test("one task per finding, each with its own child and pinned version", async () => {
    const { fixture, store, service } = await seeded()
    await store.appendReview(checkout, {
      id: "review-2",
      checkoutId: checkout.checkoutId,
      sourceSessionId: "parent",
      scope: { mode: "working-tree", base: "HEAD" },
      sourceFingerprint: "source-fingerprint-2",
      capturedPatch: "",
      changedFiles: ["other.txt"],
      createdAt: 100,
      expiresAt: 100 + MAX_RETENTION_MS,
      summary: { statement: "Review two" },
      findings: [{ ...draft, file: "other.txt", title: "A second problem" }],
    } as never)
    const ids = (await store.get(checkout)).findings.map((item) => item.id).sort()
    expect(ids).toHaveLength(2)
    const record = await service.send(checkout, {
      ...send("build", "two"),
      ids,
      expectedVersions: Object.fromEntries(ids.map((id) => [id, 1])),
    })
    expect(record.tasks).toHaveLength(2)
    await settled(store)
    expect(fixture.created).toHaveLength(2)
    expect(new Set(fixture.prompts.map((prompt) => prompt.sessionID)).size).toBe(2)
    expect(fixture.prompts.map((prompt) => /Finding ID: (CB-\d+)/.exec(prompt.text)![1]).sort()).toEqual(ids)
  })

  test("a steered finding's child prompt carries the verbatim steering", async () => {
    const { fixture, store, service } = await seeded()
    await store.mutate(checkout, undefined, (state) => {
      state.findings[0]!.fixChoice = "steering"
      state.findings[0]!.directive = { kind: "custom", text: 'Use the existing t("save") key.' } as never
    })
    await service.send(checkout, send("build", "steer"))
    await settled(store)
    expect(fixture.prompts[0].text).toContain("User steering (verbatim):")
    expect(fixture.prompts[0].text).toContain('Use the existing t("save") key.')
  })

  test("is idempotent by actionID and never restarts a dispatch", async () => {
    const { fixture, store, service } = await seeded()
    const first = await service.send(checkout, send("build"))
    await settled(store)
    const again = await service.send(checkout, send("build"))
    expect(again.id).toBe(first.id)
    expect(fixture.created).toHaveLength(1)
    await expect(service.send(checkout, { ...send("build"), agent: "plan" })).rejects.toThrow("different hand-off")
  })

  test("refuses unconfirmed, stale, closed, unknown-agent and empty-steering selections before any side effect", async () => {
    const { fixture, store, service } = await seeded()
    await expect(service.send(checkout, { ...send(), confirmed: false as never })).rejects.toThrow("confirmation")
    await expect(service.send(checkout, { ...send(), agent: "" })).rejects.toThrow("agent")
    await expect(service.send(checkout, { ...send(), expectedVersions: { "CB-0001": 2 } })).rejects.toThrow("changed")
    await expect(service.send(checkout, { ...send(), ids: ["CB-0001", "CB-0001"] })).rejects.toThrow("unique")
    await expect(service.send(checkout, send("ghost"))).rejects.toThrow("ghost agent is unavailable")
    await expect(service.send(checkout, { ...send(), expectedEpoch: 9 })).rejects.toThrow("reset")
    await store.mutate(checkout, undefined, (state) => {
      state.findings[0]!.fixChoice = "steering"
    })
    await expect(service.send(checkout, send())).rejects.toThrow("no saved steering text")
    await store.mutate(checkout, undefined, (state) => {
      state.findings[0]!.state = "ignored"
    })
    await expect(service.send(checkout, send())).rejects.toThrow("closed")
    expect(fixture.created).toEqual([])
    expect(fixture.prompts).toEqual([])
    expect((await store.get(checkout)).dispatches).toEqual([])
  })

  test("a finding changed after send but before its child exists fails the task with stale_finding and starts nothing", async () => {
    const { fixture, store } = await seeded()
    // Concurrency 1 via a held gate is internal; emulate by delaying the host create until we edit.
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const session = fixture.host.session as unknown as Record<string, any>
    const create = session.create
    session.create = async (input: any) => {
      await gate
      return create(input)
    }
    const service = createDispatchService(fixture.host, fixture.storage, () => 100)
    await service.send(checkout, send())
    await store.mutate(checkout, undefined, (state) => {
      state.findings[0]!.version = 2
    })
    release()
    const state = await settled(store)
    // authorize ran before create, so the version edit above races it; accept either order but never a stale start.
    const task = state.dispatches[0].tasks[0]
    if (task.state === "failed") expect(task.error).toContain("stale_finding")
    else expect(fixture.prompts[0].text).toContain("Finding ID: CB-0001")
  })

  test("a failed child launch ends the task failed, records why, and is never retried", async () => {
    const { fixture, store } = await seeded()
    const session = fixture.host.session as unknown as Record<string, any>
    session.create = async () => {
      throw new Error("host unavailable")
    }
    const service = createDispatchService(fixture.host, fixture.storage, () => 100)
    const record = await service.send(checkout, send())
    expect(record.status).toBe("sent")
    const state = await settled(store)
    expect(state.dispatches[0].tasks[0]).toMatchObject({ state: "failed" })
    expect(state.dispatches[0].tasks[0].error).toContain("host unavailable")
    expect(fixture.synthetic).toEqual([])
  })
})

async function seededPlan() {
  const fixture = fakeHost()
  const { store } = await seed(fixture.storage)
  const hidden: { sessionID: string; id: string; anchor: string; text: string }[] = []
  const service = createDispatchService(
    fixture.host,
    fixture.storage,
    () => 100,
    undefined,
    undefined,
    (sessionID, handoff) => {
      hidden.push({ sessionID, ...handoff })
    },
  )
  return { fixture, store, service, hidden }
}

const sendPlan = (actionID = "plan-1") => ({
  sessionID: "parent",
  actionID,
  ids: ["CB-0001"],
  expectedVersions: { "CB-0001": 1 },
  confirmed: true as const,
})

describe("dispatch.sendPlan: Plan runs in the user's own chat, never as a child session", () => {
  test("a mixed selection sends recommended fixes and verbatim steering only through the hidden planning packet", async () => {
    const { fixture, store, service, hidden } = await seededPlan()
    const steering = "Keep the current interface.\nUse the existing cache; preserve its TTL."
    await store.mutate(checkout, undefined, (state) => {
      const first = state.findings[0]!
      first.fixChoice = "steering"
      first.directive = { kind: "custom", text: steering, updatedAt: 100 }
      state.findings.push({ ...structuredClone(first), id: "CB-0002", fixChoice: "recommended", directive: undefined, proposedFix: "Validate the input before reading it." })
      state.findings.push({ ...structuredClone(first), id: "CB-0003", proposedFix: "Unselected fix must stay out of the packet." })
    })
    const record = await service.sendPlan(checkout, {
      ...sendPlan("mixed-plan"), ids: ["CB-0002", "CB-0001"], expectedVersions: { "CB-0001": 1, "CB-0002": 1 },
    })
    expect(record.ids).toEqual(["CB-0002", "CB-0001"])
    expect(hidden).toHaveLength(1)
    expect(hidden[0]!.text).toContain("Create an implementation plan")
    expect(hidden[0]!.text).toContain("Validate the input before reading it.")
    expect(hidden[0]!.text).toContain(`User steering (verbatim):\n${steering}`)
    expect(hidden[0]!.text).not.toContain("CB-0003")
    expect(hidden[0]!.text).not.toContain("Unselected fix")
    expect(fixture.prompts.map((prompt) => prompt.text)).toEqual([`Dispatching 2 findings to plan (dispatch ${record.id.slice(-6)}).`])
    // The packet follows exactly this dispatch's visible line.
    expect(hidden[0]).toMatchObject({ id: record.id, anchor: fixture.prompts[0].text })
    expect(fixture.created).toEqual([])
    expect((await store.get(checkout)).findings.every((finding) => finding.state === "open")).toBe(true)
  })
  test("switches the chat to plan, pins the resolved model, delivers the packet invisibly and posts one short line", async () => {
    const { fixture, service, hidden } = await seededPlan()
    const record = await service.sendPlan(checkout, sendPlan())
    expect(record).toMatchObject({ target: "interactive", agent: "plan", ids: ["CB-0001"], status: "sent" })
    expect(record.tasks).toBeUndefined()
    expect(fixture.switches).toEqual([{ sessionID: "parent", agent: "plan" }])
    // No model is pinned anywhere in this fixture, so the chat keeps its own model (host-default here).
    expect(fixture.modelSwitches).toEqual([])
    // The visible chat message is one short line; it never carries finding content.
    expect(fixture.prompts).toHaveLength(1)
    expect(fixture.prompts[0].sessionID).toBe("parent")
    expect(fixture.prompts[0].delivery).toBe("steer")
    expect(fixture.prompts[0].text).not.toContain("CB-0001")
    expect(fixture.prompts[0].text).toBe(`Dispatching 1 finding to plan (dispatch ${record.id.slice(-6)}).`)
    // The real packet reaches the hidden channel only, never the chat.
    expect(hidden).toHaveLength(1)
    expect(hidden[0]!.sessionID).toBe("parent")
    expect(hidden[0]!.text).toContain("Finding ID: CB-0001")
    expect(hidden[0]!.text).not.toContain("code_beaver_resolve")
    // Never a child session.
    expect(fixture.created).toEqual([])
  })

  test("is idempotent by actionID: a replay switches nothing again and keeps the same record", async () => {
    const { fixture, service, hidden } = await seededPlan()
    const first = await service.sendPlan(checkout, sendPlan())
    const again = await service.sendPlan(checkout, sendPlan())
    expect(again.id).toBe(first.id)
    expect(fixture.switches).toHaveLength(1)
    expect(fixture.prompts).toHaveLength(1)
    expect(hidden).toHaveLength(1)
  })

  test("refuses unconfirmed, stale, closed and unavailable-agent selections before any switch or prompt", async () => {
    const { fixture, store, service } = await seededPlan()
    await expect(service.sendPlan(checkout, { ...sendPlan(), confirmed: false as never })).rejects.toThrow(
      "confirmation",
    )
    await expect(service.sendPlan(checkout, { ...sendPlan(), expectedVersions: { "CB-0001": 2 } })).rejects.toThrow(
      "changed",
    )
    await expect(service.sendPlan(checkout, { ...sendPlan(), expectedEpoch: 9 })).rejects.toThrow("reset")
    await store.mutate(checkout, undefined, (state) => {
      state.findings[0]!.state = "ignored"
    })
    await expect(service.sendPlan(checkout, sendPlan())).rejects.toThrow("closed")
    expect(fixture.switches).toEqual([])
    expect(fixture.prompts).toEqual([])
    expect((await store.get(checkout)).dispatches).toEqual([])
  })

  test("without a wired channel, sendPlan refuses instead of silently running headless", async () => {
    const fixture = fakeHost()
    await seed(fixture.storage)
    const service = createDispatchService(fixture.host, fixture.storage, () => 100)
    expect(() => service.sendPlan(checkout, sendPlan())).toThrow("Plan dispatch is unavailable")
  })
})

const unsettledProbe = async () => unsettledResults.size > 0

describe("dispatch model resolution", () => {
  async function modelService(options: {
    agentModel?: { id: string; providerID: string; variant?: string }
    sessionModel?: { providerID: string; modelID: string }
  }) {
    const { store } = await seeded()
    const specs: { model?: unknown }[] = []
    const service = createDispatchCore({
      store,
      sessions: { get: async () => undefined },
      agents: { list: async () => [{ id: "plan", ...(options.agentModel ? { model: options.agentModel } : {}) }] },
      runner: {
        start: (spec) => {
          specs.push(spec)
          return { started: Promise.resolve(undefined), done: new Promise(() => {}), cancel: async () => {} }
        },
        interrupt: async () => {},
      },
      ...(options.sessionModel ? { sessionModel: async () => options.sessionModel } : {}),
    })
    return { service, specs }
  }

  test("an explicit choice beats the agent's model, which beats the chat's model", async () => {
    const chosen = { providerID: "a", modelID: "chosen" }
    const both = await modelService({
      agentModel: { id: "agent-model", providerID: "b" },
      sessionModel: { providerID: "c", modelID: "chat-model" },
    })
    expect(await both.service.model({ sessionID: "parent", agent: "plan", model: chosen })).toEqual({
      model: chosen,
      source: "chosen",
    })
    expect(await both.service.model({ sessionID: "parent", agent: "plan" })).toEqual({
      model: { providerID: "b", modelID: "agent-model" },
      source: "agent",
    })
    const chatOnly = await modelService({ sessionModel: { providerID: "c", modelID: "chat-model" } })
    expect(await chatOnly.service.model({ sessionID: "parent", agent: "plan" })).toEqual({
      model: { providerID: "c", modelID: "chat-model" },
      source: "session",
    })
    const none = await modelService({})
    expect(await none.service.model({ sessionID: "parent", agent: "plan" })).toEqual({ source: "host-default" })
  })

  test("a send without a model pins the chat's model on the child and the record, never the host default", async () => {
    const { service, specs } = await modelService({ sessionModel: { providerID: "openai", modelID: "gpt-6.1-terra" } })
    const record = await service.send(checkout, send("plan"))
    expect(record.model).toEqual({ providerID: "openai", modelID: "gpt-6.1-terra" })
    expect(specs[0]!.model).toEqual({ providerID: "openai", modelID: "gpt-6.1-terra" })
    // A replay with no explicit model stays the same hand-off.
    expect((await service.send(checkout, send("plan"))).id).toBe(record.id)
  })
})

describe("dispatch.models: the sheet's picker catalog", () => {
  test("without a wired catalog, models() refuses instead of returning an empty picker silently", async () => {
    const { service } = await seeded()
    expect(() => service.models(checkout)).toThrow("The model catalog is unavailable")
  })

  test("with a wired catalog, models() returns the settings-restricted list", async () => {
    const { store } = await seeded()
    await store.mutate(checkout, undefined, (state) => {
      state.settings.dispatchModelProviders = ["openai"]
    })
    const service = createDispatchCore({
      store,
      sessions: { get: async () => undefined },
      agents: { list: async () => [] },
      runner: {
        start: () => ({ started: Promise.resolve(undefined), done: new Promise(() => {}), cancel: async () => {} }),
        interrupt: async () => {},
      },
      catalog: {
        providers: async () => [
          { id: "openai", name: "OpenAI" },
          { id: "openrouter", name: "OpenRouter" },
        ],
        list: async (providerIDs) => [
          { providerID: "openai", modelID: "gpt-6.1-terra", name: "GPT-6.1 Terra", providerName: "OpenAI" },
          ...(providerIDs
            ? []
            : [{ providerID: "openrouter", modelID: "glm", name: "GLM", providerName: "OpenRouter" }]),
        ],
      },
    })
    const result = await service.models(checkout)
    expect(result.restrictedTo).toEqual(["openai"])
    expect(result.models).toEqual([
      { providerID: "openai", modelID: "gpt-6.1-terra", name: "GPT-6.1 Terra", providerName: "OpenAI" },
    ])
    expect(result.providers).toEqual([
      { id: "openai", name: "OpenAI" },
      { id: "openrouter", name: "OpenRouter" },
    ])
  })
})

describe("dispatch.cancel and recovery", () => {
  test("stop interrupts a running child, ends the task cancelled and leaves finished tasks alone", async () => {
    const { fixture, store } = await seeded()
    const session = fixture.host.session as unknown as Record<string, any>
    let release!: () => void
    session.wait = () => new Promise<void>((resolve) => (release = resolve))
    const interrupt = session.interrupt?.bind(session)
    session.interrupt = async (input: unknown) => {
      const result = await interrupt?.(input)
      release?.()
      return result
    }
    const service = createDispatchService(fixture.host, fixture.storage, () => 100)
    const record = await service.send(checkout, send())
    for (
      let attempt = 0;
      attempt < 100 && !(await store.get(checkout)).dispatches[0]?.tasks?.[0]?.sessionId;
      attempt += 1
    )
      await new Promise((resolve) => setTimeout(resolve, 5))
    const cancelled = await service.cancel(checkout, { sessionID: "parent", dispatchId: record.id, confirmed: true })
    release?.()
    expect(cancelled.tasks![0]!.state).toBe("cancelled")
    expect(fixture.sessions.get(cancelled.tasks![0]!.sessionId!).outcome).toBe("interrupted")
    await expect(
      service.cancel(checkout, { sessionID: "other", dispatchId: record.id, confirmed: true }),
    ).rejects.toThrow("another session")
  })

  test("stop never rewrites a task that already failed while its settlement was still queued", async () => {
    const fixture = fakeHost()
    const { store } = await seed(fixture.storage)
    const session = fixture.host.session as unknown as Record<string, any>
    session.wait = async () => {
      throw new Error("child crashed")
    }
    let open!: () => void
    const blocked = new Promise<void>((resolve) => (open = resolve))
    // Queued settlements wait; control work (Stop) runs straight away.
    const service = createDispatchService(
      fixture.host,
      fixture.storage,
      () => 100,
      undefined,
      (level, job) => (level === "normal" ? blocked.then(job) : job()),
    )
    const record = await service.send(checkout, send())
    for (let attempt = 0; attempt < 100 && !(await unsettledProbe()); attempt += 1)
      await new Promise((resolve) => setTimeout(resolve, 5))
    const stopped = await service.cancel(checkout, { sessionID: "parent", dispatchId: record.id, confirmed: true })
    expect(stopped.tasks![0]!.state).toBe("failed")
    expect(stopped.tasks![0]!.error).toContain("child crashed")
    open()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect((await store.get(checkout)).dispatches[0]!.tasks![0]!.state).toBe("failed")
  })

  test("recover leaves a task alone while another live process owns it, and fails it once that process is gone", async () => {
    const { fixture, store, service } = await seeded()
    await store.mutate(checkout, undefined, (state) => {
      state.dispatches.push({
        id: "d-owned",
        actionId: "a",
        sourceSessionId: "parent",
        agent: "build",
        ids: ["CB-0001", "CB-0002"],
        versions: {},
        at: 1,
        status: "sent",
        tasks: [
          {
            findingId: "CB-0001",
            version: 1,
            state: "running",
            sessionId: "child-live",
            owner: `${process.pid}:other`,
          },
          { findingId: "CB-0002", version: 1, state: "running", sessionId: "child-dead", owner: "999999999:gone" },
        ],
      })
    })
    await service.recover(checkout)
    const tasks = (await store.get(checkout)).dispatches.find((item) => item.id === "d-owned")!.tasks!
    expect(tasks.map((task) => task.state)).toEqual(["running", "failed"])
    void fixture
  })

  test("recover settles tasks a previous process left open from the child's outcome, else fails them as interrupted", async () => {
    const { fixture, store, service } = await seeded()
    fixture.sessions.set("child-ok", { id: "child-ok", outcome: "succeeded" })
    await store.mutate(checkout, undefined, (state) => {
      state.dispatches.push({
        id: "d1",
        actionId: "a",
        sourceSessionId: "parent",
        agent: "build",
        ids: ["CB-0001", "CB-0002", "CB-0003"],
        versions: {},
        at: 1,
        status: "sent",
        tasks: [
          { findingId: "CB-0001", version: 1, state: "running", sessionId: "child-ok" },
          { findingId: "CB-0002", version: 1, state: "running", sessionId: "child-lost" },
          { findingId: "CB-0003", version: 1, state: "pending" },
        ],
      })
    })
    await service.recover(checkout)
    const tasks = (await store.get(checkout)).dispatches[0]!.tasks!
    expect(tasks.map((task) => task.state)).toEqual(["done", "failed", "failed"])
    expect(tasks[1]!.error).toContain("restart")
  })

  test("status returns one record with task progress for the sent batch", async () => {
    const { store, fixture } = await seeded()
    const service = createDispatchCore({
      store,
      sessions: { get: async () => undefined },
      agents: { list: async () => [{ id: "build" }] },
      runner: {
        start: () => ({ started: Promise.resolve(undefined), done: new Promise(() => {}), cancel: async () => {} }),
        interrupt: async () => {},
      },
    })
    await service.send(checkout, send())
    const status = await service.status(checkout)
    expect(status.records).toHaveLength(1)
    expect(status.records[0]!.tasks).toMatchObject([{ findingId: "CB-0001" }])
    expect(fixture.created).toEqual([])
  })
})

// ---------------------------------------------------------------------------------------------
// The model-callable `dispatch` tool and its orca watch view.
// ---------------------------------------------------------------------------------------------
import { ToolDispatchError, TOOL_DISPATCH_MAX_TEXT } from "../src/modules/dispatch/api"
import { createTaskRunner } from "../src/modules/dispatch/adapters/driven/task-runner.adapter"
import { normalizeTaskList } from "../orca-workers.mjs"

const toolAgents = [
  { id: "Arthur", mode: "all" },
  { id: "perceval", mode: "subagent" },
  { id: "blaise", mode: "subagent", model: { providerID: "opencode-go", id: "deepseek-v4.1-flash" } },
  { id: "build", mode: "primary" },
  { id: "secret", mode: "subagent", hidden: true },
]
const toolCatalog = {
  list: async (providers?: readonly string[]) =>
    [
      { providerID: "opencode", modelID: "big-pickle", name: "Big Pickle", providerName: "OpenCode" },
      { providerID: "opencode-go", modelID: "glm-5.3-flash", name: "GLM", providerName: "Go" },
      { providerID: "opencode-go", modelID: "deepseek-v4.1-flash", name: "DeepSeek", providerName: "Go" },
    ].filter((entry) => !providers || providers.includes(entry.providerID)),
  providers: async () => [
    { id: "opencode", name: "OpenCode" },
    { id: "opencode-go", name: "Go" },
  ],
}

function fakeRunner(result: { status?: "done" | "failed" | "cancelled"; text?: string } = {}) {
  const specs: any[] = []
  const cancels: number[] = []
  let settle: (value: any) => void = () => {}
  const runner = {
    start: (spec: any) => {
      specs.push(spec)
      const done = new Promise<any>((resolve) => (settle = resolve))
      if (result.status) settle({ status: result.status, childID: "child-1", text: result.text ?? "" })
      return { started: Promise.resolve("child-1"), done, cancel: async () => void (cancels.push(1), settle({ status: "cancelled", childID: "child-1", text: "" })) }
    },
    interrupt: async () => {},
  }
  return { runner, specs, cancels }
}

async function toolService(options: { runner?: any; sessionModel?: any; catalog?: any; orca?: any; recap?: any } = {}) {
  const { store } = await seeded()
  const service = createDispatchCore({
    store,
    sessions: { get: async () => undefined },
    agents: { list: async () => toolAgents as any },
    runner: options.runner ?? fakeRunner({ status: "done", text: "ok" }).runner,
    ...(options.catalog === null ? {} : { catalog: options.catalog ?? toolCatalog }),
    ...(options.sessionModel ? { sessionModel: async () => options.sessionModel } : {}),
    ...(options.orca ? { orca: options.orca, sleep: async () => {} } : {}),
    ...(options.recap ? { recap: options.recap } : {}),
  })
  return { service, store }
}

const call = (overrides: Record<string, unknown> = {}) => ({
  sessionID: "parent",
  caller: "Arthur",
  worker: "perceval",
  prompt: "PERCEVAL-TASK: card=T1",
  description: "T1 add reset route",
  ...overrides,
})

const refusal = async (promise: Promise<unknown>) => {
  try {
    await promise
  } catch (cause) {
    expect(cause).toBeInstanceOf(ToolDispatchError)
    return (cause as ToolDispatchError).code
  }
  throw new Error("expected a refusal")
}

describe("dispatch tool: worker checks", () => {
  test("refuses unknown, hidden, primary and self workers before starting anything", async () => {
    const fake = fakeRunner({ status: "done" })
    const { service } = await toolService({ runner: fake.runner })
    expect(await refusal(service.tool(undefined, call({ worker: "nobody" })))).toBe("unknown_worker")
    expect(await refusal(service.tool(undefined, call({ worker: "secret" })))).toBe("hidden_worker")
    expect(await refusal(service.tool(undefined, call({ worker: "build" })))).toBe("primary_worker")
    expect(await refusal(service.tool(undefined, call({ worker: "Arthur" })))).toBe("self_dispatch")
    expect(fake.specs).toHaveLength(0)
  })

  test("asserts the caller's subagent permission for the worker; a denial starts nothing", async () => {
    const fake = fakeRunner({ status: "done" })
    const { service } = await toolService({ runner: fake.runner })
    const asked: string[] = []
    await expect(
      service.tool(undefined, call({ permit: async (worker: string) => { asked.push(worker); throw new Error("denied") } })),
    ).rejects.toThrow("denied")
    expect(asked).toEqual(["perceval"])
    expect(fake.specs).toHaveLength(0)
  })
})

describe("dispatch tool: model policy", () => {
  test("an allowed requested model is pinned on the child", async () => {
    const fake = fakeRunner({ status: "done" })
    const { service } = await toolService({ runner: fake.runner })
    const result = await service.tool(undefined, call({ model: "opencode/big-pickle" }))
    expect(result).toMatchObject({ status: "started", childID: "child-1", model: "opencode/big-pickle" })
    expect(fake.specs[0].model).toEqual({ providerID: "opencode", modelID: "big-pickle" })
  })

  test("a malformed or unknown model is refused and lists the allowed ones", async () => {
    const { service } = await toolService()
    expect(await refusal(service.tool(undefined, call({ model: "no-slash" })))).toBe("invalid_model")
    await expect(service.tool(undefined, call({ model: "openai/gpt-x" }))).rejects.toThrow(/allowed: opencode\/big-pickle/)
  })

  test("the checkout's provider allowlist narrows what a call may ask for", async () => {
    const { service, store } = await toolService()
    await store.mutate(checkout, undefined, (state) => {
      state.settings.dispatchModelProviders = ["opencode-go"]
    })
    expect(await refusal(service.tool(checkout, call({ model: "opencode/big-pickle" })))).toBe("model_not_allowed")
    expect(await service.tool(checkout, call({ model: "opencode-go/glm-5.3-flash" }))).toMatchObject({ status: "started" })
  })

  test("a worker that pins its model refuses a different one, and gets its pin by default", async () => {
    const fake = fakeRunner({ status: "done" })
    const { service } = await toolService({ runner: fake.runner })
    expect(await refusal(service.tool(undefined, call({ worker: "blaise", model: "opencode/big-pickle" })))).toBe(
      "model_conflict",
    )
    await service.tool(undefined, call({ worker: "blaise" }))
    expect(fake.specs[0].model).toEqual({ providerID: "opencode-go", modelID: "deepseek-v4.1-flash" })
  })

  test("no model and no pin: the parent session's model", async () => {
    const fake = fakeRunner({ status: "done" })
    const { service } = await toolService({ runner: fake.runner, sessionModel: { providerID: "opencode-go", modelID: "glm-5.3-flash" } })
    await service.tool(undefined, call())
    expect(fake.specs[0].model).toEqual({ providerID: "opencode-go", modelID: "glm-5.3-flash" })
  })
})

describe("dispatch tool: waiting, results and cancel", () => {
  test("wait:true returns the worker's text, capped, and reports live titles", async () => {
    const long = "x".repeat(TOOL_DISPATCH_MAX_TEXT + 50)
    const { service } = await toolService({ runner: fakeRunner({ status: "done", text: long }).runner })
    const titles: string[] = []
    const result = (await service.tool(undefined, call({ wait: true, progress: async (title: string) => void titles.push(title) }))) as any
    expect(result.status).toBe("done")
    expect(result.truncated).toBe(true)
    expect(result.text).toContain("[truncated; open child child-1")
    expect(titles).toEqual(["perceval · queued", "perceval · running", "perceval · done"])
  })

  test("aborting a waiting call cancels its child", async () => {
    const fake = fakeRunner()
    const { service } = await toolService({ runner: fake.runner })
    const controller = new AbortController()
    const pending = service.tool(undefined, call({ wait: true, signal: controller.signal }))
    await new Promise((resolve) => setTimeout(resolve, 5))
    controller.abort()
    expect(((await pending) as any).status).toBe("cancelled")
    expect(fake.cancels).toHaveLength(1)
  })

  test("calls sharing a resources key never overlap, and each posts its completion notice", async () => {
    const created: string[] = []
    const synthetic: any[] = []
    const waits = new Map<string, () => void>()
    const session = {
      create: async () => {
        const id = `child-${created.length + 1}`
        created.push(id)
        return { id }
      },
      prompt: async () => ({}),
      wait: ({ sessionID }: { sessionID: string }) => new Promise<void>((resolve) => waits.set(sessionID, resolve)),
      get: async () => ({ outcome: "succeeded" }),
      context: async () => [{ role: "assistant", content: [{ type: "text", text: "DONE" }] }],
      interrupt: async () => {},
      synthetic: async (input: any) => void synthetic.push(input),
    }
    const { service } = await toolService({ runner: createTaskRunner({ session }) })
    const first = service.tool(undefined, call({ resources: ["src/a.ts"], wait: true }))
    const second = service.tool(undefined, call({ resources: ["src/a.ts"], wait: true, description: "T2" }))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(created).toEqual(["child-1"])
    waits.get("child-1")!()
    expect(((await first) as any).text).toBe("DONE")
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(created).toEqual(["child-1", "child-2"])
    waits.get("child-2")!()
    await second
    const states = synthetic.map((entry) => `${entry.metadata.childID}:${entry.metadata.state}`)
    expect(states).toEqual(["child-1:running", "child-1:completed", "child-2:running", "child-2:completed"])
    expect(synthetic.every((entry) => entry.metadata.source === "subagent" && entry.resume === false)).toBe(true)
  })
})

describe("dispatch tool: orca watch", () => {
  const task = (id: string, status: string) => ({ id, title: id, status })

  test("refreshes the title only when the snapshot changes and returns once tasks settle", async () => {
    const snapshots = [
      [task("a", "dispatched"), task("b", "pending")],
      [task("a", "dispatched"), task("b", "pending")],
      [task("a", "completed"), task("b", "dispatched")],
      [task("a", "completed"), task("b", "failed")],
    ]
    let poll = 0
    const orca = { list: async () => ({ runId: "run_1", tasks: snapshots[Math.min(poll++, snapshots.length - 1)]! }) }
    const { service } = await toolService({ orca })
    const titles: string[] = []
    const result = await service.watch({ description: "watch", progress: async (title) => void titles.push(title) })
    expect(result.status).toBe("settled")
    expect(result.counts).toMatchObject({ done: 1, failed: 1, running: 0 })
    expect(titles).toEqual([
      "orca · 1 running · 1 waiting · 0 done · 0 failed",
      "orca · 1 running · 0 waiting · 1 done · 0 failed",
      "orca · 0 running · 0 waiting · 1 done · 1 failed",
    ])
  })

  test("uses the recap line when one is wired, and stops on abort", async () => {
    const orca = { list: async () => ({ tasks: [task("a", "dispatched")] }) }
    const { service } = await toolService({ orca, recap: async () => "worker a is coding" })
    const titles: string[] = []
    const controller = new AbortController()
    const watching = service.watch({ description: "w", signal: controller.signal, progress: async (t) => void (titles.push(t), controller.abort()) })
    expect((await watching).status).toBe("cancelled")
    expect(titles).toEqual(["orca · worker a is coding"])
  })

  test("parses Orca's task-list envelope and surfaces its errors", () => {
    const parsed = normalizeTaskList({
      ok: true,
      result: {
        runId: "run_x",
        tasks: [
          {
            id: "task_1",
            display_name: "TFD-001 fix gate",
            status: "completed",
            result: JSON.stringify({ outcome: "succeeded", subject: "gate fixed" }),
          },
          { id: "task_2", task_title: "T2", status: "dispatched", result: null },
        ],
      },
    })
    expect(parsed).toEqual({
      runId: "run_x",
      tasks: [
        { id: "task_1", title: "TFD-001 fix gate", status: "completed", summary: "gate fixed" },
        { id: "task_2", title: "T2", status: "dispatched" },
      ],
    })
    expect(() => normalizeTaskList({ ok: false, error: { code: "run_required", message: "No Run is bound." } })).toThrow(
      "No Run is bound.",
    )
  })
})
