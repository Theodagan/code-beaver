/** @jsxImportSource @opentui/solid */
import { expect, spyOn, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { PluginContextProvider } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import type { JSX } from "@opentui/solid"
import { createComponent, createSignal } from "solid-js"
import { ScrollBoxRenderable, type TextareaRenderable } from "@opentui/core"
import { createCodeBeaverV2Tui } from "../src/hosts/opencode/tui"
import { MemoryStorage, seed } from "./helpers-v2"
import { theme, lightTheme } from "./native-theme"
import { registerReviewTools } from "../src/hosts/opencode/register-tools"
import { wireReviewService, wireFindingsService } from "../src/main/services"
import { checkout, draft, fakeHost } from "./helpers-v2"

/** The app renders role labels from this harness settings.get response; the resolved fallbacks name the agents. */
const TUI_AGENTS = [
  { id: "plan", name: "Plan", mode: "primary", edits: false },
  { id: "Sherlock", name: "Sherlock", mode: "primary", edits: false },
  { id: "build", name: "Build", mode: "primary", edits: true },
]
const TUI_ROLES = { plan: "plan", task: "build", fixNow: "build", reviewer: "Sherlock" }

test("captured publication broadcasts into the mounted sidebar and returns a linked finding", async () => {
  const f = fakeHost(),
    tools = new Map<string, any>()
  const server = {
    ...f.host,
    tool: {
      transform: async (edit: any) => {
        edit({ add: (definition: any) => tools.set(definition.name, definition) })
        return { dispose: async () => {} }
      },
    },
  } as any
  const findings = wireFindingsService(f.storage)
  let emit!: (event: { data: { sessionID: string; checkoutId: string } }) => void
  const rpc = new Proxy(
    {
      events: {
        on: (_name: string, handler: typeof emit) => {
          emit = handler
          return () => {}
        },
      },
    },
    {
      get(target, key: string) {
        if (key === "events") return target.events
        if (key === "state.get") return async () => findings.get(checkout)
        if (key === "settings.get")
          return async () => {
            const state = await findings.get(checkout)
            return {
              revision: state.revision,
              settings: state.settings,
              resolvedBase: "main",
              agents: TUI_AGENTS,
              roles: { plan: "plan", task: "build", fixNow: "build", reviewer: "Sherlock" },
            }
          }
        return async () => ({})
      },
    },
  )
  let renderSidebar!: (input: { sessionID: string }) => JSX.Element
  const ctx = {
    theme,
    data: { session: { get: (id: string) => ({ id, location: { directory: checkout.canonicalDirectory } }) } },
    client: { rpc: () => rpc },
    keymap: { layer() {} },
    ui: {
      router: { current: () => ({ type: "session", sessionID: "parent" }) },
      panel: { open() {} },
      toast: { show() {} },
      dialog: {},
      slot: ({ append, render }: any) => {
        if (append === "sidebar.content") renderSidebar = render
        return () => {}
      },
    },
  } as unknown as Context
  const dispose = createCodeBeaverV2Tui().setup(ctx) as () => void
  const view = await testRender(
    () => <PluginContextProvider value={ctx}>{renderSidebar({ sessionID: "parent" })}</PluginContextProvider>,
    { width: 39, height: 35 },
  )
  try {
    await Bun.sleep(0)
    await view.renderOnce()
    expect(view.captureCharFrame()).toContain("Not reviewed yet")
    await registerReviewTools(server, {
      findings,
      reviews: wireReviewService(server, f.storage),
      assertSession: async () => checkout,
      changed: async (sessionID: string) => emit({ data: { sessionID, checkoutId: checkout.checkoutId } }),
    } as Parameters<typeof registerReviewTools>[1])
    const { proposedFix, ...evidence } = draft
    expect(tools.has("code_beaver_finding_publish")).toBe(false)
    // Seed an immutable captured request: the tool under test must consume it,
    // not create a no-source publication as a shortcut.
    const { createCheckoutStore } = await import("../src/modules/findings/adapters/driven/checkout-store.adapter")
    const { diff } = await import("./helpers-v2")
    const store = createCheckoutStore(f.storage)
    const at = Date.now()
    await store.reserveReviewRequest(checkout, {
      id: "captured",
      sessionId: "parent",
      scope: "uncommitted",
      status: "uncertain",
      createdAt: at,
      message: "captured",
      snapshot: {
        scope: { mode: "uncommitted", base: "HEAD" },
        baseRef: "HEAD",
        headRef: "a".repeat(40),
        sourceFingerprint: "fp",
        changedFiles: [draft.file],
        capturedPatch: diff,
        capturedAt: at,
      },
    })
    const result = await tools.get("code_beaver_review_publish").execute(
      {
        requestID: "captured",
        sourceFingerprint: "fp",
        report: {
          scope: { mode: "working-tree" },
          language: "en",
          summary: "Captured finding",
          steering: { detected: false, files: [], status: "Warn" },
          changes: [{ file: draft.file, purpose: "Update" }],
          findings: [{ ...evidence, fix_suggestion: proposedFix }],
        },
      },
      { sessionID: "parent" },
    )
    await Bun.sleep(0)
    await view.renderOnce()
    expect((await findings.get(checkout)).findings).toHaveLength(1)
    expect(view.captureCharFrame()).not.toContain("Not reviewed yet")
    expect(result.content).toContain("```code-beaver-finding")
    expect(result.content).toContain("CB-0001")
  } finally {
    dispose()
    view.renderer.destroy()
  }
})

test("broadcast filtering coalesces checkout updates without repeated settings reads", async () => {
  const { store, context } = await seed(new MemoryStorage(), "/work/checkout", Date.now())
  let snapshot = await store.get(context)
  let emit!: (event: { data: { sessionID: string; checkoutId?: string } }) => void
  const calls: string[] = []
  let release: (() => void) | undefined
  let hold = false
  const rpc = new Proxy(
    {
      events: {
        on: (_name: string, callback: typeof emit) => {
          emit = callback
          return () => {}
        },
      },
    },
    {
      get(target, key: string) {
        if (key === "events") return target.events
        return async () => {
          calls.push(key)
          if (key === "state.get") {
            if (hold) {
              hold = false
              await new Promise<void>((resolve) => {
                release = resolve
              })
            }
            return snapshot
          }
          if (key === "settings.get")
            return {
              revision: snapshot.revision,
              settings: snapshot.settings,
              resolvedBase: "main",
              agents: TUI_AGENTS,
              roles: TUI_ROLES,
            }
          return {}
        }
      },
    },
  )
  const [route, setRoute] = createSignal({ type: "session", sessionID: "parent" })
  let renderSidebar!: (input: { sessionID: string }) => JSX.Element
  const ctx = {
    theme,
    data: { session: { get: (id: string) => ({ id, location: { directory: "/work/checkout" } }) } },
    client: { rpc: () => rpc },
    keymap: { layer() {} },
    ui: {
      router: { current: route },
      panel: { open() {} },
      toast: { show() {} },
      dialog: {},
      slot: ({ append, render }: any) => {
        if (append === "sidebar.content") renderSidebar = render
        return () => {}
      },
    },
  } as unknown as Context
  const dispose = createCodeBeaverV2Tui().setup(ctx) as () => void
  const view = await testRender(
    () => <PluginContextProvider value={ctx}>{renderSidebar({ sessionID: "parent" })}</PluginContextProvider>,
    { width: 39, height: 35 },
  )
  const settle = async () => {
    await Bun.sleep(0)
    await view.renderOnce()
  }
  try {
    await settle()
    expect(calls.filter((key) => key === "settings.get")).toHaveLength(1)
    // The section opens expanded; no click is needed to reveal the body.
    calls.length = 0
    for (let i = 0; i < 100; i++) emit({ data: { sessionID: `unrelated-${i}` } })
    for (let i = 0; i < 100; i++) emit({ data: { sessionID: "parent", checkoutId: "foreign-checkout" } })
    await settle()
    expect(calls).toEqual([])
    // Same checkout, previously unseen session: update display preferences from
    // state.get rather than fetching settings/default base again.
    snapshot = {
      ...snapshot,
      revision: snapshot.revision + 1,
      settings: { reviewerId: "Sherlock", display: { mascot: false, motion: false } },
      findings: [],
    }
    for (let i = 0; i < 100; i++) emit({ data: { sessionID: "unseen-sibling", checkoutId: context.checkoutId } })
    await settle()
    expect(calls).toEqual(["state.get"])
    expect(view.renderer.root.findDescendantById("cb-beaver")).toBeUndefined()
    expect(view.renderer.root.findDescendantById("cb-latest-review")).toBeDefined()
    const latest = view
      .captureCharFrame()
      .split("\n")
      .find((row) => row.includes("✓ 0 open"))!
    expect(latest).toContain("Review")
    expect(latest).toContain("✓")
    expect(view.renderer.root.findDescendantById("cb-latest-review-graph")).toBeUndefined()
    calls.length = 0
    // An event during a pending read needs one trailing read, not a lost update
    // or one read per broadcast.
    hold = true
    emit({ data: { sessionID: "parent", checkoutId: context.checkoutId } })
    await Bun.sleep(0)
    for (let i = 0; i < 100; i++) emit({ data: { sessionID: "checkout", checkoutId: context.checkoutId } })
    release!()
    await settle()
    expect(calls).toEqual(["state.get", "state.get"])
    calls.length = 0
    setRoute({ type: "session", sessionID: "other" })
    await settle()
    expect(calls.filter((key) => key === "settings.get")).toHaveLength(1)
    dispose()
    calls.length = 0
    emit({ data: { sessionID: "other", checkoutId: context.checkoutId } })
    await settle()
    expect(calls).toEqual([])
  } finally {
    view.renderer.destroy()
    dispose()
  }
})

test("checkout events coalesce reads, ignore 100 foreign broadcasts, and synchronize sibling settings", async () => {
  const { store, context } = await seed(new MemoryStorage(), "/work/checkout", Date.now())
  let snapshot = await store.get(context)
  let listener!: (event: { data: { sessionID: string; checkoutId?: string } }) => void
  let renderSidebar!: (input: { sessionID: string }) => JSX.Element
  const calls: string[] = []
  let release: (() => void) | undefined
  let gate: Promise<void> | undefined
  const rpc = new Proxy(
    {
      events: {
        on: (_: string, callback: typeof listener) => {
          listener = callback
          return () => {}
        },
      },
    },
    {
      get(target, key: string) {
        if (key === "events") return target.events
        return async () => {
          calls.push(key)
          if (key === "state.get") {
            await gate
            return structuredClone(snapshot)
          }
          if (key === "settings.get")
            return {
              revision: snapshot.revision,
              settings: snapshot.settings,
              resolvedBase: "main",
              agents: TUI_AGENTS,
              roles: TUI_ROLES,
            }
          return {}
        }
      },
    },
  )
  let mounted = false
  const ctx = {
    theme,
    data: { session: { get: (id: string) => ({ id, location: { directory: "/work/checkout" } }) } },
    client: { rpc: () => rpc },
    // The real host throws "Keymap.Provider is missing" for a layer made outside a mounted component.
    keymap: {
      layer() {
        if (!mounted) throw new Error("Keymap.Provider is missing")
      },
    },
    ui: {
      router: { current: () => ({ type: "session", sessionID: "parent" }) },
      slot: ({ append, render }: any) => {
        if (append === "sidebar.content") renderSidebar = render
        return () => {}
      },
      toast: { show() {} },
      panel: { open() {} },
    },
  } as unknown as Context
  const dispose = createCodeBeaverV2Tui().setup(ctx) as () => void
  mounted = true
  const view = await testRender(
    () => <PluginContextProvider value={ctx}>{renderSidebar({ sessionID: "parent" })}</PluginContextProvider>,
    { width: 45, height: 40 },
  )
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await view.renderOnce()
  }
  const emit = (sessionID: string, checkoutId?: string) => listener({ data: { sessionID, checkoutId } })
  try {
    await settle()
    calls.length = 0
    for (let i = 0; i < 100; i++) emit("unrelated")
    emit("parent", "another-checkout")
    await settle()
    expect(calls).toEqual([])
    for (let i = 0; i < 100; i++) emit("unseen-sibling", context.checkoutId)
    await settle()
    expect(calls).toEqual(["state.get"])
    calls.length = 0
    gate = new Promise<void>((resolve) => {
      release = resolve
    })
    emit("parent")
    await Promise.resolve()
    for (let i = 0; i < 100; i++) emit("checkout", context.checkoutId)
    release!()
    gate = undefined
    await settle()
    expect(calls).toEqual(["state.get", "state.get"])
    calls.length = 0
    snapshot = {
      ...snapshot,
      revision: snapshot.revision + 1,
      findings: [],
      reviews: [],
      settings: { ...snapshot.settings, base: "sibling-base", display: { mascot: false, motion: false } },
    }
    emit("checkout", context.checkoutId)
    await settle()
    await view.renderOnce()
    expect(view.renderer.root.findDescendantById("cb-beaver")).toBeUndefined()
    // With nothing left to summarise the launcher shows, and reads its preview and refs.
    expect(view.captureCharFrame()).toContain("Not reviewed yet")
    await view.mockMouse.click(
      view.renderer.root.findDescendantById("cb-new-review")!.x + 1,
      view.renderer.root.findDescendantById("cb-new-review")!.y + 1,
    )
    await settle()
    await view.renderOnce()
    expect(view.captureCharFrame()).toContain("sibling-base")
    expect(calls.filter((key) => !["review.preview", "git.refs"].includes(key))).toEqual(["state.get"])
  } finally {
    view.renderer.destroy()
    dispose()
  }
  calls.length = 0
  emit("parent", context.checkoutId)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(calls).toEqual([])
})

function host(width: number, palette: typeof theme, presentation?: "panel" | "fullscreen") {
  return (async () => {
    const { store, context } = await seed(new MemoryStorage(), "/work/checkout", Date.now())
    const snapshot = await store.get(context)
    snapshot.findings.push({ ...snapshot.findings[0], id: "CB-0002", severity: "Low", title: "Another finding" })
    let renderSidebar!: (input: { sessionID: string }) => JSX.Element
    let renderPanel!: (input: any) => JSX.Element
    const calls: { method: string; input: any }[] = []
    const opened: string[] = []
    const presentations: unknown[] = []
    const toasts: string[] = []
    const registered: { language: string; disposed: boolean; render: (token: { text: string }) => any }[] = []
    const [route, setRoute] = createSignal({ type: "session", sessionID: "parent" })
    const [panelPresentation, setPanelPresentation] = createSignal(presentation ?? "panel")
    const rpc = new Proxy(
      { events: { on: () => () => {} } },
      {
        get(target, key: string) {
          if (key === "events") return target.events
          return async (input: any) => {
            calls.push({ method: key, input })
            if (key === "state.get") return snapshot
            if (key === "settings.get")
              return {
                revision: 1,
                settings: { reviewerId: "Sherlock" },
                resolvedBase: "main",
                agents: TUI_AGENTS,
                roles: TUI_ROLES,
              }
            if (key === "dispatch.send" || key === "dispatch.sendPlan")
              return { id: "d", actionId: input.actionID, target: input.target, ids: input.ids, status: "sent" }
            if (key === "dispatch.status") return { records: [], runs: [] }
            if (key === "finding.directive") {
              const finding = snapshot.findings.find((item) => item.id === input.findingId)!
              finding.directive = { kind: input.kind, text: input.text, updatedAt: 1 }
              finding.fixChoice = "steering"
              finding.version += 1
              snapshot.revision += 1
              return { revision: snapshot.revision, finding }
            }
            if (key === "finding.fixChoice") {
              const finding = snapshot.findings.find((item) => item.id === input.findingId)!
              if (finding.version !== input.expectedVersion) throw new Error("Finding changed")
              finding.fixChoice = input.choice
              finding.version += 1
              snapshot.revision += 1
              return { revision: snapshot.revision, finding }
            }
            return {}
          }
        },
      },
    )
    const ctx = {
      theme: palette,
      data: { session: { get: (id: string) => ({ id, location: { directory: "/work/checkout" } }) } },
      client: { rpc: () => rpc },
      keymap: { layer() {} },
      markdown: {
        registerCodeBlockRenderer: (language: string, render: (token: { text: string }) => any) => {
          const entry = { language, disposed: false, render }
          registered.push(entry)
          return () => (entry.disposed = true)
        },
      },
      ui: {
        router: { current: route },
        panel: {
          current: () => ({ name: "code-beaver-v2.review", presentation: panelPresentation() }),
          open: (name: string, options: unknown) => {
            const next = (options as { presentation?: "panel" | "fullscreen" } | undefined)?.presentation
            if (next) setPanelPresentation(next)
            presentations.push(options)
            return opened.push(name)
          },
        },
        slot: ({ append, render }: any) => {
          if (append === "sidebar.content") renderSidebar = render
          if (append === "session.panel") renderPanel = render
          return () => {}
        },
        toast: { show: (input: { message: string }) => toasts.push(input.message) },
        dialog: {},
      },
    } as unknown as Context
    const dispose = createCodeBeaverV2Tui().setup(ctx) as () => void
    let sidebarMounts = 0
    const SidebarSlot = (input: { sessionID: string }) => {
      sidebarMounts += 1
      return renderSidebar(input)
    }
    const sidebarInput = {
      get sessionID() {
        return route().sessionID
      },
    }
    const panelInput = {
      name: "code-beaver-v2.review",
      get sessionID() {
        return route().sessionID
      },
      width: 84,
      get presentation() {
        return panelPresentation()
      },
      focused: true,
      focus() {},
      close() {},
      toggleFullscreen() {},
    }
    const view = await testRender(
      () => (
        <PluginContextProvider value={ctx}>
          <box flexDirection="row" width="100%">
            <box flexDirection="column" width={width}>
              <text>Neighbor before</text>
              {createComponent(SidebarSlot, sidebarInput)}
              <text>Neighbor after</text>
            </box>
            <box flexDirection="column" flexGrow={1} height={46}>
              {renderPanel(panelInput)}
            </box>
          </box>
        </PluginContextProvider>
      ),
      { width: width + 84, height: 48 },
    )
    ;(ctx as unknown as { renderer: unknown }).renderer = view.renderer
    const settle = async (rounds = 2) => {
      for (let i = 0; i < rounds; i++) {
        await Bun.sleep(5)
        await view.renderOnce()
      }
    }
    const click = async (id: string) => {
      await view.renderOnce()
      const node = view.renderer.root.findDescendantById(id)!
      if (!node) throw new Error(`Missing control ${id}\n${view.captureCharFrame()}`)
      let parent = node.parent
      while (parent) {
        if (
          parent instanceof ScrollBoxRenderable &&
          (node.y < parent.y || node.y + node.height > parent.y + parent.height)
        ) {
          parent.scrollChildIntoView(id)
          await view.renderOnce()
        }
        parent = parent.parent
      }
      await view.mockMouse.click(node.x, node.y)
      await settle(1)
    }
    const clickAt = async (id: string, row: number) => {
      await view.renderOnce()
      const node = view.renderer.root.findDescendantById(id)!
      await view.mockMouse.click(node.x, node.y + row)
      await settle(1)
    }
    return {
      view,
      settle,
      click,
      clickAt,
      calls,
      opened,
      presentations,
      toasts,
      registered,
      dispose,
      setRoute,
      mounts: () => sidebarMounts,
      frame: () => view.captureCharFrame(),
    }
  })()
}

for (const width of [30, 39, 80])
  for (const palette of [theme, lightTheme])
    test(`mounted sidebar: disclosure, selection, quick dispatch and navigation at ${width} in ${palette === theme ? "dark" : "light"}`, async () => {
      const h = await host(width, palette)
      try {
        await h.settle()
        expect(h.frame()).toMatch(/▼ (•ᴥ• )?Code Beaver/)
        expect(
          h
            .frame()
            .split("\n")
            .find((line) => line.includes("Code Beaver")),
        ).toContain("1● 1◆")
        expect(h.frame()).not.toContain("Group: Severity ▼")
        expect(h.registered.map((entry) => entry.language)).toEqual(["code-beaver-finding"])
        await h.click("cb-sidebar-toggle")
        expect(h.frame()).toMatch(/▶ (•ᴥ• )?Code Beaver/)
        expect(h.view.renderer.root.findDescendantById("cb-summary")).toBeUndefined()
        h.view.renderer.root.findDescendantById("cb-sidebar-toggle")!.focus()
        h.view.mockInput.pressKey("RETURN")
        await h.settle(1)
        expect(h.frame()).toMatch(/▼ (•ᴥ• )?Code Beaver/)
        // The glyph selects; the quick-dispatch bar replaces the footer.
        await h.click("cb-more")
        h.view.mockInput.pressKey("RETURN")
        await h.settle()
        expect(h.frame()).toContain("Group: Severity ▼")
        await h.click("cb-glyph-CB-0001")
        expect(h.frame()).toContain("1 selected · 0 steered")
        await h.click("cb-dispatch")
        await h.settle()
        expect(h.calls.some((call) => call.method === "dispatch.send" || call.method === "dispatch.sendPlan")).toBe(
          false,
        )
        await h.click("cb-sheet-send")
        await h.settle()
        // Plan is interactive: it goes through dispatch.sendPlan, never the headless dispatch.send.
        expect(h.calls.some((call) => call.method === "dispatch.send")).toBe(false)
        expect(h.calls.find((call) => call.method === "dispatch.sendPlan")!.input).toMatchObject({
          sessionID: "parent",
          ids: ["CB-0001"],
          expectedVersions: { "CB-0001": 1 },
          confirmed: true,
        })
        // Sending clears the shared selection.
        expect(
          h.view.renderer.root.findDescendantById("cb-sidebar")?.findDescendantById("cb-quick-dispatch"),
        ).toBeUndefined()
        if (h.view.renderer.root.findDescendantById("cb-workspace-pane-list")) await h.click("cb-workspace-pane-list")
        await h.click("cb-glyph-CB-0002")
        await h.click("cb-target-task")
        await h.click("cb-dispatch")
        await h.settle()
        await h.click("cb-sheet-send")
        await h.settle()
        const sends = h.calls.filter((call) => call.method === "dispatch.send")
        expect(sends.at(-1)!.input).toMatchObject({ agent: "build", ids: ["CB-0002"] })
        expect(h.calls.some((call) => ["review.start", "dispatch.start"].includes(call.method))).toBe(false)
        // Route changes keep one mounted section; home hides it.
        h.setRoute({ type: "session", sessionID: "other" })
        await h.settle(1)
        expect(h.mounts()).toBe(1)
        expect(h.calls.some((call) => call.method === "settings.get" && call.input.sessionID === "other")).toBe(true)
        h.setRoute({ type: "home", sessionID: "" })
        await h.settle(1)
        expect(h.view.renderer.root.findDescendantById("cb-sidebar-toggle")).toBeUndefined()
        h.setRoute({ type: "session", sessionID: "parent" })
        await h.settle()
        expect(h.mounts()).toBe(1)
        expect(h.frame()).toContain("Neighbor after")
      } finally {
        h.view.renderer.destroy()
        h.dispose()
      }
      expect(h.registered[0].disposed).toBe(true)
    })

test("a title opens the panel on that finding; typing steering saves it verbatim and selects it", async () => {
  const h = await host(40, theme)
  try {
    await h.settle()
    await h.click("cb-more")
    h.view.mockInput.pressKey("RETURN")
    await h.settle()
    await h.click("cb-title-CB-0002")
    expect(h.presentations).toContainEqual({ presentation: "fullscreen" })
    await h.settle()
    expect(h.frame()).toContain("◆ LOW · CB-0002")
    expect(h.frame()).toContain("(●) Recommended")
    const editor = h.view.renderer.root.findDescendantById("cb-steer-CB-0002") as TextareaRenderable
    ;(h.view.renderer.root.findDescendantById("cb-detail-scroll") as ScrollBoxRenderable).scrollChildIntoView(
      "cb-fix-steering",
    )
    await h.settle()
    editor.focus()
    await h.view.mockInput.typeText("Only the reader")
    await h.settle(1)
    expect(h.frame()).toContain("(●) My steering")
    await Bun.sleep(300)
    await h.settle()
    const save = h.calls.filter((call) => call.method === "finding.directive").at(-1)!
    expect(save.input).toMatchObject({ findingId: "CB-0002", kind: "custom", text: "Only the reader" })
    expect(h.frame()).toContain("(●) My steering")
    // The sidebar row now carries the steered mark.
    expect(h.view.renderer.root.findDescendantById("cb-findings-recap")).toBeUndefined()
    // Recommended keeps the text but switches the dispatched fix, version-guarded.
    await h.clickAt("cb-fix-choice", 0)
    await h.settle()
    expect(h.calls.filter((call) => call.method === "finding.fixChoice").at(-1)!.input).toEqual({
      expectedCheckoutId: "a".repeat(64),
      expectedEpoch: 0,
      sessionID: "parent",
      findingId: "CB-0002",
      choice: "recommended",
      expectedVersion: 2,
    })
    expect(h.frame()).toContain("(●) Recommended")
    expect(editor.plainText).toBe("Only the reader")
    expect(h.frame()).not.toMatch(/◇ Another finding\s+✎/)
  } finally {
    h.view.renderer.destroy()
    h.dispose()
  }
})

test("workspace finding navigation preserves fullscreen without reopening the panel", async () => {
  const h = await host(40, theme, "fullscreen")
  try {
    await h.settle()
    await h.click("cb-title-CB-0002")
    expect(h.opened).toEqual([])
    expect(h.presentations).toEqual([])
    expect(h.frame()).toContain("◆ LOW · CB-0002")
    expect(h.toasts).not.toContain("Finding not loaded in chat")
  } finally {
    h.view.renderer.destroy()
    h.dispose()
  }
})

for (const mounted of [false, true])
  test(`finding navigation stays local with chat anchors ${mounted ? "mounted" : "absent"}`, async () => {
    const h = await host(40, theme)
    const chat = new ScrollBoxRenderable(h.view.renderer, { id: "test-chat", width: 40, height: 5, scrollY: true })
    h.view.renderer.root.add(chat)
    const scroll = spyOn(chat, "scrollChildIntoView")
    try {
      await h.settle()
      if (mounted) {
        for (const id of ["CB-0001", "CB-0002"]) {
          chat.add(h.registered[0].render({ text: `${id}\nscope:${"a".repeat(64)}:0` }))
        }
        await h.settle()
      }
      await h.click("cb-next")
      expect(h.frame()).toContain("◆ LOW · CB-0002")
      await h.click("cb-prev")
      expect(h.frame()).toContain("● HIGH · CB-0001")
      expect(h.toasts).toEqual([])
      expect(scroll).not.toHaveBeenCalled()
    } finally {
      scroll.mockRestore()
      h.view.renderer.destroy()
      h.dispose()
    }
  })

test("last finding opens bulk dispatch and previous returns to the last finding", async () => {
  const h = await host(40, theme)
  try {
    await h.settle()
    await h.click("cb-detail-select")
    await h.click("cb-next")
    expect(h.frame()).toContain("2 / 3")
    await h.click("cb-next")
    expect(h.frame()).toContain("3 / 3")
    expect(h.frame()).toContain("Selected findings")
    expect(h.view.renderer.root.findDescendantById("cb-sheet-CB-0001")).toBeDefined()
    expect(h.calls.some((call) => call.method === "dispatch.send")).toBe(false)
    await h.click("cb-prev")
    expect(h.frame()).toContain("2 / 3")
    expect(h.frame()).toContain("CB-0002")
  } finally {
    h.view.renderer.destroy()
    h.dispose()
  }
})

test("detail Dispatch toggles selection; the batch is submitted from the dispatch view", async () => {
  const h = await host(40, theme, "fullscreen")
  try {
    await h.settle()
    await h.click("cb-glyph-CB-0001")
    await h.click("cb-title-CB-0002")
    await h.click("cb-detail-select")
    expect(h.calls.some((call) => call.method === "dispatch.send")).toBe(false)
    await h.click("cb-workspace-pane-list")
    expect(h.frame()).toContain("2 selected")
    await h.click("cb-dispatch")
    expect(h.frame()).toContain("Selected findings")
    expect(h.view.renderer.root.findDescendantById("cb-sheet-CB-0001")).toBeDefined()
    expect(h.view.renderer.root.findDescendantById("cb-sheet-CB-0002")).toBeDefined()
    expect(h.calls.some((call) => call.method === "dispatch.send")).toBe(false)
  } finally {
    h.view.renderer.destroy()
    h.dispose()
  }
})

test("chat Details explicitly opens the panel even from a fullscreen workspace", async () => {
  const h = await host(40, theme, "fullscreen")
  try {
    await h.settle()
    const card = h.registered[0].render({
      text: `[High] Incorrect branch\nCB-0001 · /work/checkout/file.txt:1\nDetails · Discuss · Explain\nscope:${"a".repeat(64)}:0`,
    })
    h.view.renderer.root.add(card)
    await h.settle()
    h.view.renderer.root.findDescendantById("cb-anchor-CB-0001-details")!.focus()
    h.view.mockInput.pressKey("RETURN")
    await h.settle()
    expect(h.presentations).toContainEqual({ presentation: "panel" })
    expect(h.calls.some((call) => ["dispatch.send", "finding.check", "finding.discuss"].includes(call.method))).toBe(
      false,
    )
  } finally {
    h.view.renderer.destroy()
    h.dispose()
  }
})
