import { describe, expect, test } from "bun:test"
import { createComputed, createRoot } from "solid-js"
import { createWorkspaceController } from "../src/ui/state/workspace-controller"
import type { WorkspaceRpc } from "../src/ui/state/workspace-controller"
import { MemoryStorage, seed, fakeHost, draft } from "./helpers-v2"
import { wireDispatchService as createDispatchService } from "../src/main/services"
import { wireFindingsService as createFindingsService } from "../src/main/services"
import { MAX_RETENTION_MS } from "../src/modules/findings/api"
import { createWorkbenchActions } from "../src/ui/state/workbench-actions"
import type { Context } from "@opencode/plugin/tui/context"

async function draftFixture() {
  let now = 100
  let rejectWrites = false
  let writes = 0
  const storage = new MemoryStorage()
  const { context, store } = await seed(storage)
  const service = createFindingsService(storage, () => now)
  const rpc: WorkspaceRpc = {
    "state.get": async () => service.get(context),
    "finding.directive": async (input) => {
      writes += 1
      if (rejectWrites) throw new Error("RPC unavailable")
      return service.setDirective(context, input.findingId, input.expectedRevision, input, input.expectedEpoch)
    },
    "finding.disposition": async (input) =>
      service.disposition(context, input.expectedRevision, input, { actor: "user", at: now }),
  }
  let disposeRoot = () => {}
  const workspace = createRoot((stop) => {
    disposeRoot = stop
    return createWorkspaceController(rpc, () => now)
  })
  workspace.navigate("session-1")
  await workspace.refresh()
  return {
    context,
    storage,
    store,
    service,
    rpc,
    workspace,
    writes: () => writes,
    failWrites: (value: boolean) => {
      rejectWrites = value
    },
    time: (value: number) => {
      now = value
    },
    dispose() {
      workspace.dispose()
      disposeRoot()
    },
  }
}

describe("native workspace persistence", () => {
  test("an ignored finding can be restored to the inbox; only ignored findings can", async () => {
    const f = await draftFixture()
    try {
      await f.workspace.disposition("CB-0001", "ignored", "noise")
      expect(f.workspace.findings().find((item) => item.id === "CB-0001")?.state).toBe("ignored")
      await f.workspace.disposition("CB-0001", "open")
      const restored = f.workspace.findings().find((item) => item.id === "CB-0001")!
      expect(restored.state).toBe("open")
      expect(restored.history.map((entry) => entry.state).slice(-2)).toEqual(["ignored", "open"])
      const current = await f.service.get(f.context)
      await expect(
        f.service.disposition(
          f.context,
          current.revision,
          { findingId: "CB-0001", expectedVersion: restored.version, state: "open" },
          { actor: "user", at: 100 },
        ),
      ).rejects.toThrow("Only an ignored finding can be restored")
    } finally {
      f.dispose()
    }
  })
  test("plain SDK RPC failures expose their message in workspace state", async () => {
    const f = await draftFixture()
    try {
      f.rpc["state.get"] = async () => {
        throw { type: "rpc.internal", message: "RPC call failed" }
      }
      await f.workspace.refresh()
      expect(f.workspace.error()).toBe("RPC call failed")
    } finally {
      f.dispose()
    }
  })
  async function rereview(f: Awaited<ReturnType<typeof draftFixture>>) {
    return f.store.appendReview(f.context, {
      id: "review-after-reset",
      checkoutId: f.context.checkoutId,
      sourceSessionId: "session-1",
      scope: { mode: "working-tree", base: "HEAD" },
      sourceFingerprint: "new-source",
      capturedPatch: "",
      changedFiles: [draft.file],
      createdAt: 100,
      expiresAt: 100 + MAX_RETENTION_MS,
      summary: { statement: "New review" },
      findings: [{ ...draft, proposedFix: "NEW ADVICE" }],
    })
  }

  test("purge adopts revision zero, clears selection/drafts, and rereview confirms exactly the delivered advice", async () => {
    const f = await draftFixture()
    try {
      let state = await f.service.get(f.context)
      await f.service.setDirective(f.context, "CB-0001", state.revision, { kind: "custom", text: "Old saved advice" })
      await f.workspace.refresh()
      f.workspace.selectFindings(["CB-0001"])
      f.workspace.setInspectedId("CB-0001")
      f.failWrites(true)
      f.workspace.editDirective("CB-0001", "Old unsaved advice")
      await f.workspace.flushDrafts()
      const before = f.workspace.snapshot()!
      await f.service.purge(f.context, true)
      await f.workspace.refresh()
      expect(f.workspace.revision()).toBe(0)
      expect(f.workspace.snapshot()?.epoch).toBe(1)
      expect(f.workspace.findings()).toEqual([])
      expect([...f.workspace.selectedIds()]).toEqual([])
      expect(f.workspace.inspectedId()).toBeUndefined()
      expect(f.workspace.draftFor("CB-0001")).toBeUndefined()
      await rereview(f)
      await f.workspace.refresh()
      expect(f.workspace.findings()[0]?.id).toBe(before.findings[0]?.id)
      expect(f.workspace.findings()[0]?.version).toBe(1)
      expect(f.workspace.fixDirectives()["CB-0001"]).toBe("NEW ADVICE")
      const { host, prompts, sessions, created } = fakeHost(f.context.canonicalDirectory, f.storage)
      sessions.set("session-1", { id: "session-1", location: { directory: f.context.canonicalDirectory } })
      const dispatch = createDispatchService(host, f.storage, () => 100)
      const errors: string[] = []
      const actions = createWorkbenchActions(
        {
          ui: {
            dialog: {},
            toast: {
              show: ({ message, variant }: { message: string; variant: string }) => {
                if (variant === "error") errors.push(message)
              },
            },
          },
        } as unknown as Context,
        {
          "dispatch.send": async (input: Parameters<typeof dispatch.send>[1]) => dispatch.send(f.context, input),
        } as unknown as Parameters<typeof createWorkbenchActions>[1],
        f.workspace,
        () => ({ plan: { id: "plan" }, task: { id: "build" }, fixNow: { id: "build" } }),
      )
      f.workspace.selectFindings(["CB-0001"])
      // Pressing Dispatch is the confirmation (wireframe S2): no dialog in between.
      await actions.dispatch("task")
      expect(errors).toEqual([])
      // The task runs as a child of the workspace's own session, started on the spot.
      for (let attempt = 0; attempt < 100 && !prompts.length; attempt += 1) await new Promise((r) => setTimeout(r, 5))
      expect(prompts).toHaveLength(1)
      expect(created).toHaveLength(1)
      expect(created[0].parentID).toBe("session-1")
      expect(prompts[0].sessionID).not.toBe("session-1")
      // The saved choice made after the purge reaches the child's prompt; stale text never does.
      expect(prompts[0].text).toContain("NEW ADVICE")
      expect(prompts[0].text).not.toContain("Use after")
      expect(prompts[0].text).not.toContain("Old unsaved advice")
    } finally {
      f.dispose()
    }
  })

  test("reset while away invalidates cached selections and drafts even when rereview already reused the ID", async () => {
    const f = await draftFixture()
    try {
      f.failWrites(true)
      f.workspace.selectFindings(["CB-0001"])
      f.workspace.setInspectedId("CB-0001")
      f.workspace.editDirective("CB-0001", "Before purge")
      await f.workspace.flushDrafts()
      const read = f.rpc["state.get"]
      f.rpc["state.get"] = async (input) => {
        const state = await read(input)
        return input.sessionID === "other" ? { ...state, checkoutId: "other", canonicalDirectory: "/other" } : state
      }
      f.workspace.navigate("other")
      await f.workspace.refresh()
      await f.service.purge(f.context, true)
      await rereview(f)
      f.workspace.navigate("session-1")
      await f.workspace.refresh()
      expect([...f.workspace.selectedIds()]).toEqual([])
      expect(f.workspace.inspectedId()).toBeUndefined()
      expect(f.workspace.draftFor("CB-0001")).toBeUndefined()
      expect(f.workspace.fixDirectives()["CB-0001"]).toBe("NEW ADVICE")
    } finally {
      f.dispose()
    }
  })

  test("same-epoch revision regressions and old-epoch responses cannot replace the mounted snapshot", async () => {
    const f = await draftFixture()
    try {
      const old = f.workspace.snapshot()!
      await f.service.setDirective(f.context, "CB-0001", old.revision, { kind: "custom", text: "Current" })
      await f.workspace.refresh()
      const read = f.rpc["state.get"]
      f.rpc["state.get"] = async () => old
      await f.workspace.refresh()
      expect(f.workspace.fixDirectives()["CB-0001"]).toBe("Current")
      f.rpc["state.get"] = read
      await f.service.purge(f.context, true)
      await f.workspace.refresh()
      f.rpc["state.get"] = async () => ({ ...old, revision: 999 })
      await f.workspace.refresh()
      expect(f.workspace.findings()).toEqual([])
      expect(f.workspace.revision()).toBe(0)
    } finally {
      f.dispose()
    }
  })

  test("a purge before the send lands rejects reused IDs before any prompt is posted", async () => {
    const f = await draftFixture()
    try {
      const { host, prompts } = fakeHost(f.context.canonicalDirectory, f.storage)
      const dispatch = createDispatchService(host, f.storage, () => 100)
      const errors: string[] = []
      const actions = createWorkbenchActions(
        {
          ui: {
            dialog: {},
            toast: {
              show: ({ message, variant }: { message: string; variant: string }) => {
                if (variant === "error") errors.push(message)
              },
            },
          },
        } as unknown as Context,
        {
          "dispatch.send": async (input: Parameters<typeof dispatch.send>[1]) => {
            await f.service.purge(f.context, true)
            await rereview(f)
            return dispatch.send(f.context, input)
          },
        } as unknown as Parameters<typeof createWorkbenchActions>[1],
        f.workspace,
        () => ({ plan: { id: "plan" }, task: { id: "build" }, fixNow: { id: "build" } }),
      )
      await actions.dispatch("task", ["CB-0001"])
      expect(prompts).toEqual([])
      expect(errors[0]).toContain("Checkout was reset")
    } finally {
      f.dispose()
    }
  })

  test("unresolved drafts block both dispatch and deferred documentation", async () => {
    const f = await draftFixture()
    try {
      f.failWrites(true)
      f.workspace.selectFindings(["CB-0001"])
      f.workspace.editDirective("CB-0001", "Unsaved instruction")
      await f.workspace.flushDrafts()
      let calls = 0
      const errors: string[] = []
      const remote = new Proxy(
        {},
        {
          get: () => async () => {
            calls += 1
          },
        },
      ) as Parameters<typeof createWorkbenchActions>[1]
      const actions = createWorkbenchActions(
        { ui: { toast: { show: ({ message }: { message: string }) => errors.push(message) } } } as unknown as Context,
        remote,
        f.workspace,
      )
      await actions.dispatch("task")
      await actions.defer("CB-0001")
      expect(calls).toBe(0)
      expect(errors).toHaveLength(2)
      expect(errors.every((message) => message.includes("conflicting"))).toBe(true)
    } finally {
      f.dispose()
    }
  })

  test("saves a conflict only after approval of the current server version", async () => {
    const f = await draftFixture()
    try {
      f.workspace.editDirective("CB-0001", "Retained choice")
      const state = await f.service.get(f.context)
      await f.service.setDirective(f.context, "CB-0001", state.revision, { kind: "custom", text: "Server choice" })
      await f.workspace.flushDrafts()
      const version = f.workspace.findings()[0]!.version
      expect(await f.workspace.resolveDraft("CB-0001", version)).toBe(true)
      expect((await f.service.get(f.context)).findings[0]?.directive?.text).toBe("Retained choice")
      expect(f.workspace.draftFor("CB-0001")).toBeUndefined()
    } finally {
      f.dispose()
    }
  })

  test("retains failed verbatim text across navigation and retries only explicitly", async () => {
    const f = await draftFixture()
    try {
      f.failWrites(true)
      const text = "  Preserve exactly\nincluding whitespace  "
      f.workspace.editDirective("CB-0001", text)
      expect(await f.workspace.flushDrafts()).toBe(false)
      expect(f.workspace.draftFor("CB-0001")?.status).toBe("failed")
      f.workspace.navigate("session-2")
      await f.workspace.refresh()
      f.workspace.navigate("session-1")
      await f.workspace.refresh()
      expect(f.workspace.fixDirectives()["CB-0001"]).toBe(text)
      expect(await f.workspace.flushDrafts()).toBe(false)
      expect(f.writes()).toBe(1)
      f.failWrites(false)
      expect(await f.workspace.saveDirective("CB-0001", text)).toBe(true)
      expect((await f.service.get(f.context)).findings[0]?.directive?.text).toBe(text)
      expect(f.workspace.draftFor("CB-0001")).toBeUndefined()
    } finally {
      f.dispose()
    }
  })

  test("requires explicit conflict resolution against the displayed version", async () => {
    const f = await draftFixture()
    try {
      const text = "My unsaved instructions"
      f.workspace.editDirective("CB-0001", text)
      let current = await f.service.get(f.context)
      await f.service.setDirective(f.context, "CB-0001", current.revision, {
        kind: "custom",
        text: "Another session's instructions",
      })
      expect(await f.workspace.flushDrafts()).toBe(false)
      f.workspace.navigate("session-2")
      await f.workspace.refresh()
      expect(f.workspace.draftFor("CB-0001")?.status).toBe("conflict")
      expect(f.workspace.fixDirectives()["CB-0001"]).toBe(text)
      const displayedVersion = f.workspace.findings()[0]!.version
      expect(await f.workspace.saveDirective("CB-0001", text)).toBe(false)
      current = await f.service.get(f.context)
      await f.service.setDirective(f.context, "CB-0001", current.revision, {
        kind: "custom",
        text: "Yet another update",
      })
      expect(await f.workspace.resolveDraft("CB-0001", displayedVersion)).toBe(false)
      expect((await f.service.get(f.context)).findings[0]?.directive?.text).toBe("Yet another update")
      expect(f.workspace.draftFor("CB-0001")?.status).toBe("conflict")
      f.workspace.discardDraft("CB-0001")
      expect(f.workspace.fixDirectives()["CB-0001"]).toBe("Yet another update")
    } finally {
      f.dispose()
    }
  })

  test("does not remove a newer edit when an older save is acknowledged", async () => {
    const f = await draftFixture()
    try {
      const write = f.rpc["finding.directive"]
      let release!: () => void
      let started!: () => void
      const admitted = new Promise<void>((resolve) => {
        started = resolve
      })
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      let first = true
      f.rpc["finding.directive"] = async (input) => {
        if (first) {
          first = false
          started()
          await gate
        }
        return write(input)
      }
      f.workspace.editDirective("CB-0001", "First edit")
      const flushing = f.workspace.flushDrafts()
      await admitted
      f.workspace.editDirective("CB-0001", "Second edit")
      release()
      expect(await flushing).toBe(true)
      expect((await f.service.get(f.context)).findings[0]?.directive?.text).toBe("Second edit")
    } finally {
      f.dispose()
    }
  })

  test("never shows stale steering between save acknowledgement and refresh", async () => {
    const f = await draftFixture()
    const id = "CB-0001"
    const text = "Keep this verbatim"
    const observed: string[] = []
    const stop = createRoot((dispose) => {
      createComputed(() => {
        const finding = f.workspace.findings().find((item) => item.id === id)
        observed.push(f.workspace.draftFor(id)?.text ?? finding?.directive?.text ?? "")
      })
      return dispose
    })
    try {
      f.workspace.editDirective(id, text)
      observed.length = 0
      expect(await f.workspace.flushDrafts()).toBe(true)
      expect(f.workspace.draftFor(id)).toBeUndefined()
      expect(observed.length).toBeGreaterThan(0)
      expect(new Set(observed)).toEqual(new Set([text]))
    } finally {
      stop()
      f.dispose()
    }
  })

  test("isolates equal finding IDs in different checkouts and expires old source drafts", async () => {
    const f = await draftFixture()
    try {
      f.failWrites(true)
      f.workspace.editDirective("CB-0001", "Only checkout A")
      await f.workspace.flushDrafts()
      const read = f.rpc["state.get"]
      f.rpc["state.get"] = async (input) => {
        const state = await read(input)
        return input.sessionID === "other"
          ? { ...state, checkoutId: "b".repeat(64), canonicalDirectory: "/other" }
          : state
      }
      f.workspace.navigate("other")
      await f.workspace.refresh()
      expect(f.workspace.draftFor("CB-0001")).toBeUndefined()
      expect(f.workspace.fixDirectives()["CB-0001"]).not.toBe("Only checkout A")
      f.workspace.navigate("session-1")
      await f.workspace.refresh()
      const deadline = f.workspace.draftFor("CB-0001")!.expiresAt
      expect(deadline).toBe(100 + MAX_RETENTION_MS)
      f.time(deadline - 1)
      f.workspace.editDirective("CB-0001", "Still same deadline")
      expect(f.workspace.draftFor("CB-0001")!.expiresAt).toBe(deadline)
      f.time(deadline)
      await f.workspace.flushDrafts()
      expect(f.workspace.draftFor("CB-0001")).toBeUndefined()
      expect(f.workspace.fixDirectives()["CB-0001"]).toBeUndefined()
    } finally {
      f.dispose()
    }
  })

  test("autosaves verbatim drafts and shares selection/drafts across sessions in one checkout", async () => {
    const storage = new MemoryStorage()
    const { context } = await seed(storage)
    const service = createFindingsService(storage, () => 100)
    const rpc: WorkspaceRpc = {
      "state.get": async () => service.get(context),
      "finding.directive": async (input) =>
        service.setDirective(context, input.findingId, input.expectedRevision, input),
      "finding.disposition": async (input) =>
        service.disposition(context, input.expectedRevision, input, { actor: "user", at: 100 }),
    }
    let dispose = () => {}
    const workspace = createRoot((stop) => {
      dispose = stop
      return createWorkspaceController(rpc, () => 100)
    })
    try {
      workspace.navigate("session-1")
      await workspace.refresh()
      workspace.selectFindings(["CB-0001"])
      workspace.setInspectedId("CB-0001")
      workspace.editDirective("CB-0001", "  Preserve this verbatim\nincluding whitespace  ")
      expect(await workspace.flushDrafts()).toBe(true)
      workspace.navigate("session-2")
      await workspace.refresh()
      expect([...workspace.selectedIds()]).toEqual(["CB-0001"])
      expect(workspace.inspectedId()).toBe("CB-0001")
      expect(workspace.fixDirectives()["CB-0001"]).toBe("  Preserve this verbatim\nincluding whitespace  ")
      const version = workspace.findings()[0]!.version
      workspace.editDirective("CB-0001", workspace.fixDirectives()["CB-0001"]!)
      await workspace.flushDrafts()
      expect((await service.get(context)).findings[0]?.version).toBe(version)
    } finally {
      workspace.dispose()
      dispose()
    }
  })
})

describe("checkout change within a session", () => {
  function snap(checkoutId: string, id: string) {
    return {
      revision: 1,
      checkoutId,
      findings: [{ id, state: "open", version: 1, history: [] }],
      reviews: [],
      dispatches: [],
    } as never
  }
  function build(read: () => Promise<never>) {
    let stop = () => {}
    const workspace = createRoot((dispose) => {
      stop = dispose
      return createWorkspaceController({ "state.get": read } as unknown as WorkspaceRpc)
    })
    return { workspace, stop }
  }

  test("rescope drops the previous checkout's findings and adopts the new one", async () => {
    let current = snap("checkout-a", "A-1")
    const { workspace, stop } = build(async () => current)
    workspace.navigate("s1")
    await workspace.refresh()
    expect(workspace.findings().map((f) => f.id)).toEqual(["A-1"])
    current = snap("checkout-b", "B-1")
    workspace.rescope()
    expect(workspace.findings()).toEqual([])
    await workspace.refresh()
    expect(workspace.findings().map((f) => f.id)).toEqual(["B-1"])
    expect(workspace.snapshot()?.checkoutId).toBe("checkout-b")
    workspace.dispose()
    stop()
  })

  test("a failed read after rescope never leaves the old checkout's review visible", async () => {
    let fail = false
    const { workspace, stop } = build(async () => {
      if (fail) throw new Error("daemon unavailable")
      return snap("checkout-a", "A-1")
    })
    workspace.navigate("s1")
    await workspace.refresh()
    fail = true
    workspace.rescope()
    await workspace.refresh()
    expect(workspace.findings()).toEqual([])
    expect(workspace.snapshot()).toBeUndefined()
    expect(workspace.error()).toContain("daemon unavailable")
    workspace.dispose()
    stop()
  })

  test("an ordinary failed poll keeps the current checkout's review", async () => {
    let fail = false
    const { workspace, stop } = build(async () => {
      if (fail) throw new Error("blip")
      return snap("checkout-a", "A-1")
    })
    workspace.navigate("s1")
    await workspace.refresh()
    fail = true
    await workspace.refresh()
    expect(workspace.findings().map((f) => f.id)).toEqual(["A-1"])
    workspace.dispose()
    stop()
  })
})
