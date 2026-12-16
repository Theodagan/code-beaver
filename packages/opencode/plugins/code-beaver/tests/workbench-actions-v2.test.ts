import { expect, test } from "bun:test"
import { createRoot } from "solid-js"
import type { Context } from "@opencode/plugin/tui/context"
import { createWorkspaceController } from "../src/ui/state/workspace-controller"
import { createWorkbenchActions } from "../src/ui/state/workbench-actions"
import { MemoryStorage, seed } from "./helpers-v2"

async function fixture() {
  const { store, context } = await seed(new MemoryStorage())
  const snapshot = await store.get(context)
  snapshot.findings.push({ ...snapshot.findings[0], id: "CB-0002" })
  const calls: { method: string; input: any }[] = []
  const commands: any[] = []
  let confirmed = true
  let selected: string | undefined
  let onRead = () => {}
  let previewError: string | undefined
  const workspace = createRoot(() =>
    createWorkspaceController({
      "state.get": async () => {
        onRead()
        return snapshot
      },
      "finding.directive": async () => {
        throw new Error("unexpected")
      },
      "finding.disposition": async () => {
        throw new Error("unexpected")
      },
      "finding.fixChoice": async () => {
        throw new Error("unexpected")
      },
    }),
  )
  workspace.navigate("parent")
  await workspace.refresh()
  workspace.selectFindings(["CB-0002"])
  const toasts: { message: string; variant?: string }[] = []
  // The dispatch roles are injected by the app from the settings response; tests can repoint them.
  let roles = {
    plan: { id: "plan", name: "Plan" },
    task: { id: "build", name: "Build" },
    fixNow: { id: "build", name: "Build" },
  }
  const ctx = {
    ui: {
      dialog: { confirm: async () => confirmed, select: async () => selected, alert: async () => {} },
      toast: { show: (input: { message: string; variant?: string }) => toasts.push(input) },
    },
    client: { session: { command: async (input: unknown) => commands.push(input) } },
  } as unknown as Context
  const rpc = new Proxy(
    {},
    {
      get: (_, method: string) => async (input: unknown) => {
        calls.push({ method, input })
        if (method === "dispatch.send") return { id: "dispatch-1", target: "task", ids: [], status: "sent" }
        if (method === "review.preview") {
          if (previewError) throw new Error(previewError)
          return {
            scope: {},
            headRef: "HEAD",
            changedFiles: ["file.txt"],
            files: [{ path: "file.txt", added: 1, removed: 1 }],
            baseRef: "main",
            sourceFingerprint: "frozen",
          }
        }
        if (method === "review.start") return { id: "request", status: "queued", message: "Queued" }
        if (method === "report.export")
          return { path: "docs/reports/2026-11-01-code-beaver-uncommitted-en.md", language: "english" }
        if (method === "finding.resolve") {
          const resolveInput = input as { findingId: string; expectedVersion: number }
          if (resolveInput.expectedVersion !== 1)
            return {
              results: [
                {
                  findingId: resolveInput.findingId,
                  resolved: false,
                  error: "Finding changed; refresh before resolving",
                },
              ],
            }
          return { results: [{ findingId: resolveInput.findingId, resolved: true }] }
        }
        if (method === "dispatch.send") {
          const send = input as { ids?: string[]; agent?: string }
          return {
            id: "dispatch-1",
            agent: send.agent,
            ids: send.ids ?? [],
            versions: {},
            at: 1,
            status: "sent",
            tasks: [],
          }
        }
        if (method === "dispatch.sendPlan") {
          const send = input as { ids?: string[] }
          return { id: "dispatch-1", target: "interactive", ids: send.ids ?? [], versions: {}, at: 1, status: "sent" }
        }
        return {}
      },
    },
  ) as Parameters<typeof createWorkbenchActions>[1]
  return {
    workspace,
    snapshot,
    calls,
    commands,
    toasts,
    actions: createWorkbenchActions(ctx, rpc, workspace, () => roles),
    setRoles(next: Partial<typeof roles>) {
      roles = { ...roles, ...next }
    },
    confirm(value: boolean) {
      confirmed = value
    },
    select(value: string | undefined) {
      selected = value
    },
    onRead(value: () => void) {
      onRead = value
    },
    previewFails(message?: string) {
      previewError = message
    },
  }
}

test("dispatch as a task sends the resolved agent with the chosen ids, versions and epoch, without changing bulk selection", async () => {
  const f = await fixture()
  try {
    await f.actions.dispatch("task", ["CB-0001"])
    expect(f.calls.find((c) => c.method === "dispatch.send")!.input).toEqual({
      expectedCheckoutId: "a".repeat(64),
      sessionID: "parent",
      actionID: expect.any(String),
      agent: "build",
      ids: ["CB-0001"],
      expectedVersions: { "CB-0001": 1 },
      expectedEpoch: 0,
      confirmed: true,
    })
    expect(f.calls.some((c) => ["dispatch.agents", "dispatch.start"].includes(c.method))).toBe(false)
    expect([...f.workspace.selectedIds()]).toEqual(["CB-0002"])
    expect(f.toasts.at(-1)!.message).toContain("Started 1 fix with Build")
    expect(f.toasts.at(-1)!.message).toContain("its own task")
  } finally {
    f.workspace.dispose()
  }
})

test("the task agent id comes from the resolved roles, and the labels follow the agent", async () => {
  const f = await fixture()
  try {
    f.setRoles({ task: { id: "perceval", name: "Perceval" } })
    await f.actions.dispatch("task", ["CB-0001"])
    expect(f.calls.find((c) => c.method === "dispatch.send")!.input).toMatchObject({ agent: "perceval" })
    expect(f.toasts.at(-1)!.message).toContain("Started 1 fix with Perceval")
    // A role without a display name falls back to the id.
    f.setRoles({ task: { id: "glide" } })
    await f.actions.dispatch("task", ["CB-0001"])
    expect(f.calls.at(-1)!.input).toMatchObject({ agent: "glide" })
    expect(f.toasts.at(-1)!.message).toContain("Started 1 fix with glide")
  } finally {
    f.workspace.dispose()
  }
})

test("dispatch forwards an explicit model override to the RPC call, for both task and interactive targets", async () => {
  const f = await fixture()
  try {
    const model = { providerID: "openai", modelID: "gpt-6.1-terra" }
    await f.actions.dispatch("task", ["CB-0001"], undefined, model)
    expect(f.calls.find((c) => c.method === "dispatch.send")!.input).toMatchObject({ model })
    await f.actions.dispatch("interactive", ["CB-0001"], undefined, model)
    expect(f.calls.find((c) => c.method === "dispatch.sendPlan")!.input).toMatchObject({ model })
    expect(f.calls.find((c) => c.method === "dispatch.sendPlan")!.input).not.toHaveProperty("agent")
  } finally {
    f.workspace.dispose()
  }
})

test("dispatch as interactive switches this chat through dispatch.sendPlan, never dispatch.send, without changing bulk selection", async () => {
  const f = await fixture()
  try {
    await f.actions.dispatch("interactive", ["CB-0001"])
    expect(f.calls.some((c) => c.method === "dispatch.send")).toBe(false)
    expect(f.calls.find((c) => c.method === "dispatch.sendPlan")!.input).toEqual({
      expectedCheckoutId: "a".repeat(64),
      sessionID: "parent",
      actionID: expect.any(String),
      ids: ["CB-0001"],
      expectedVersions: { "CB-0001": 1 },
      expectedEpoch: 0,
      confirmed: true,
    })
    expect([...f.workspace.selectedIds()]).toEqual(["CB-0002"])
    expect(f.toasts.at(-1)!.message).toContain("Switched this chat to Plan with 1 finding")
  } finally {
    f.workspace.dispose()
  }
})

test("dispatch without ids sends the selection", async () => {
  const f = await fixture()
  try {
    const result = await f.actions.dispatch("task")
    expect(f.calls.find((c) => c.method === "dispatch.send")!.input).toMatchObject({
      agent: "build",
      ids: ["CB-0002"],
    })
    expect(result).toMatchObject({ sent: true, count: 1, target: "task" })
  } finally {
    f.workspace.dispose()
  }
})

test("a session change while dispatching cancels the send", async () => {
  const f = await fixture()
  try {
    let reads = 0
    f.onRead(() => {
      if (++reads === 2) f.workspace.navigate("elsewhere")
    })
    await f.actions.dispatch("interactive", ["CB-0001"])
    expect(f.calls.some((c) => c.method === "dispatch.send")).toBe(false)
  } finally {
    f.workspace.dispose()
  }
})

for (const scope of ["uncommitted", "committed-vs-base", "range"] as const)
  test(`launcher scope ${scope} is captured before launch, with the focus as instructions`, async () => {
    const f = await fixture()
    try {
      const problem = await f.actions.review({
        scope,
        ...(scope === "range" ? { range: "main..HEAD" } : {}),
        instructions: "  the RPC error paths ",
      })
      expect(problem).toBeUndefined()
      expect(f.calls.find((c) => c.method === "review.preview")!.input.scope).toBe(scope)
      expect(f.calls.find((c) => c.method === "review.start")!.input).toMatchObject({
        scope,
        expectedFingerprint: "frozen",
        instructions: "the RPC error paths",
        ...(scope === "range" ? { range: "main..HEAD" } : {}),
      })
    } finally {
      f.workspace.dispose()
    }
  })

test("a previewed fingerprint is reused, and a failing preview returns the failed card's message", async () => {
  const f = await fixture()
  try {
    await f.actions.review({ scope: "all-vs-base", expectedFingerprint: "seen", paths: ["file.txt"] })
    expect(f.calls.some((c) => c.method === "review.preview")).toBe(false)
    expect(f.calls.find((c) => c.method === "review.start")!.input).toMatchObject({
      expectedFingerprint: "seen",
      paths: ["file.txt"],
    })
    f.calls.length = 0
    f.previewFails("Base origin/mian doesn't resolve.")
    expect(await f.actions.review({ scope: "all-vs-base" })).toBe("Base origin/mian doesn't resolve.")
    expect(f.calls.some((c) => c.method === "review.start")).toBe(false)
    expect(await f.actions.review({ scope: "range" })).toBe("Choose a commit or a from..to range")
  } finally {
    f.workspace.dispose()
  }
})

test("review cancellation requires a current active request and explicit confirmation", async () => {
  const f = await fixture()
  f.snapshot.reviewRequests = [
    {
      id: "review-running",
      sessionId: "parent",
      scope: "uncommitted",
      status: "running",
      message: "Running",
      createdAt: 100,
    },
  ]
  try {
    f.confirm(false)
    await f.actions.stopReview("review-running")
    expect(f.calls.some((c) => c.method === "review.cancel")).toBe(false)
    f.confirm(true)
    await f.actions.stopReview("review-running")
    expect(f.calls.find((c) => c.method === "review.cancel")!.input).toMatchObject({
      requestID: "review-running",
      confirmed: true,
    })
  } finally {
    f.workspace.dispose()
  }
})

test("Export writes the report server-side; Document passes the note", async () => {
  const f = await fixture()
  try {
    await f.actions.exportReport()
    expect(f.calls.find((c) => c.method === "report.export")!.input).toMatchObject({ sessionID: "parent" })
    expect(f.toasts.find((t) => t.variant === "info")?.message).toContain("docs/reports/")
    await f.actions.defer("CB-0001", "  later, with tests ")
    expect(f.calls.find((c) => c.method === "finding.defer")!.input).toMatchObject({
      findingId: "CB-0001",
      expectedVersion: 1,
      reason: "later, with tests",
      confirmed: true,
    })
  } finally {
    f.workspace.dispose()
  }
})

test("manual resolution is immediate, records a user-attributed resolution, and reports refusal honestly", async () => {
  const f = await fixture()
  try {
    // No confirmation: one activation is one guarded write.
    await f.actions.resolve("CB-0001")
    expect(f.calls.find((c) => c.method === "finding.resolve")!.input).toMatchObject({
      sessionID: "parent",
      findingId: "CB-0001",
      expectedVersion: 1,
      expectedCheckoutId: "a".repeat(64),
    })
    expect(f.toasts.at(-1)!.message).toContain("marked resolved")
    expect(f.toasts.at(-1)!.variant).toBe("success")
    // Service refusal (stale version) surfaces as a warning, not success.
    f.snapshot.findings[0]!.version = 3
    await f.actions.resolve("CB-0001")
    expect(f.toasts.at(-1)!.variant).toBe("warning")
    expect(f.toasts.at(-1)!.message).toContain("Could not record resolution")
    // A non-open finding is refused before any write.
    f.snapshot.findings[1]!.state = "ignored"
    await f.actions.resolve("CB-0002")
    expect(f.toasts.at(-1)!.message).toContain("Only an open finding")
    expect(f.calls.filter((c) => c.method === "finding.resolve")).toHaveLength(2)
  } finally {
    f.workspace.dispose()
  }
})

test("Fix Now starts only the current finding as its own task with the resolved fixNow agent, without touching selection", async () => {
  const f = await fixture()
  try {
    f.confirm(true)
    await f.actions.fixNow("CB-0001")
    const sends = f.calls.filter((c) => c.method === "dispatch.send")
    expect(sends).toHaveLength(1)
    expect(sends[0]!.input).toMatchObject({
      sessionID: "parent",
      agent: "build",
      ids: ["CB-0001"],
      expectedVersions: { "CB-0001": 1 },
      expectedEpoch: 0,
      confirmed: true,
      expectedCheckoutId: "a".repeat(64),
    })
    expect(f.toasts.at(-1)!.message).toContain("Fixing CB-0001 with Build now as its own task")
    expect(f.toasts.at(-1)!.variant).toBe("success")
    // The fixNow role decides the implementer; a role without a name falls back to the id.
    f.setRoles({ fixNow: { id: "perceval" } })
    await f.actions.fixNow("CB-0001")
    expect(f.calls.filter((c) => c.method === "dispatch.send")).toHaveLength(2)
    expect(f.calls.filter((c) => c.method === "dispatch.send")[1]!.input).toMatchObject({ agent: "perceval" })
    expect(f.toasts.at(-1)!.message).toContain("Fixing CB-0001 with perceval now as its own task")
    // Batch selection is untouched and no chooser opens.
    expect([...f.workspace.selectedIds()]).toEqual(["CB-0002"])
    // A closed finding is refused before anything starts.
    f.snapshot.findings[1]!.state = "deferred"
    await f.actions.fixNow("CB-0002")
    expect(f.toasts.at(-1)!.message).toContain("expired, closed or unavailable")
    expect(f.calls.filter((c) => c.method === "dispatch.send")).toHaveLength(2)
  } finally {
    f.workspace.dispose()
  }
})
