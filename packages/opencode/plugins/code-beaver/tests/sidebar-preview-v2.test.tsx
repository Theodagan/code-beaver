/** @jsxImportSource @opentui/solid */
import { expect, spyOn, test } from "bun:test"
import { createSignal } from "solid-js"
import { ScrollBoxRenderable } from "@opentui/core"
import { latestReview, publicationOpenCounts, relativePublicationAge } from "../src/ui/state/sidebar-model"
import { createWorkspaceController, type CheckoutSnapshot } from "../src/ui/state/workspace-controller"
import { createCodeBeaverApp } from "../src/ui/app"
import { Sidebar } from "../src/ui/sidebar/Sidebar"
import { ReviewPanel } from "../src/ui/panel/ReviewPanel"
import { fakePanel, fakeSidebar, finding, mount, s1Review } from "./ui-fixtures-v2"
import { theme, lightTheme } from "./native-theme"
import { createCodeBeaverV2Tui } from "../src/hosts/opencode/tui"
import { PANEL_NAME } from "../src/ui/panel/name"

test("delayed hydration and same-scope refreshes preserve the chosen summary", async () => {
  const snapshot: CheckoutSnapshot = {
    checkoutId: "checkout",
    scopeRef: "refs/heads/main",
    revision: 1,
    epoch: 0,
    findings: [finding({ id: "CB-0005", title: "Retained finding" })],
    reviews: [s1Review()],
    dispatches: [],
  }
  let release!: (value: CheckoutSnapshot) => void
  const response = new Promise<CheckoutSnapshot>((resolve) => {
    release = resolve
  })
  const rpc = { "state.get": async () => structuredClone(await response) }
  const workspace = createWorkspaceController(rpc as never)
  const app = createCodeBeaverApp({ theme, ui: { panel: { open: () => true } } } as never, rpc as never, workspace, {
    display: () => ({ mascot: false, motion: false }),
    settings: () => undefined,
    refreshSettings: async () => {},
  })
  try {
    workspace.navigate("new-session")
    app.panel.openRetainedReport?.()
    expect(app.panel.view()).toBe("report")
    release(snapshot)
    await workspace.refresh()
    expect(app.panel.presentationState?.()).toBe("open")
    expect(app.panel.view()).toBe("report")
    expect(app.panel.finding()?.id).toBe("CB-0005")
    // A new response object with equal or increased revision must not navigate.
    await workspace.refresh()
    expect(app.panel.view()).toBe("report")
    snapshot.revision++
    await workspace.refresh()
    expect(app.panel.view()).toBe("report")
    app.panel.openFinding("CB-0005")
    expect(app.panel.view()).toBe("finding")
    expect(app.panel.finding()?.id).toBe("CB-0005")
    app.panel.openDispatchSheet("CB-0005")
    await workspace.refresh()
    expect(app.panel.view()).toBe("dispatch")
    expect(app.panel.dispatchItems()).toHaveLength(1)
    snapshot.epoch = 1
    await workspace.refresh()
    expect(app.panel.view()).not.toBe("dispatch")
    expect(app.panel.dispatchItems()).toHaveLength(0)
  } finally {
    app.dispose()
    workspace.dispose()
  }
})

test("review preview selects newest retained source and counts only current open membership", () => {
  const now = Date.now()
  const review = s1Review({ id: "new", createdAt: now - 20, expiresAt: now + 1000 })
  const snapshot = {
    reviews: [
      review,
      { ...review, id: "old", createdAt: now - 100 },
      { ...review, id: "expired", createdAt: now, expiresAt: now },
    ],
  } as CheckoutSnapshot
  expect(latestReview(snapshot, now)?.id).toBe("new")
  expect(latestReview({ reviews: [{ ...review, kind: undefined }] } as CheckoutSnapshot, now)?.id).toBe("new")
  expect(latestReview(undefined, now)).toBeUndefined()
  const findings = [
    finding({ id: "CB-0005", severity: "Low" }),
    finding({ id: "CB-0006", state: "fixed" }),
    finding({ id: "CB-0007", state: "ignored" }),
    finding({ id: "CB-0008", state: "deferred" }),
    finding({ id: "older", severity: "High" }),
  ]
  expect(publicationOpenCounts(review, findings)).toEqual({ High: 0, Medium: 0, Low: 1 })
  expect(publicationOpenCounts(review, [])).toEqual({ High: 0, Medium: 0, Low: 0 })
})

test("relative age uses compact units and dates at three calendar months", () => {
  const at = new Date(2026, 0, 31, 12).getTime()
  for (const [delta, label] of [
    [-1, "<1min"],
    [59_999, "<1min"],
    [60_000, "1min"],
    [3_600_000, "1h"],
    [86_400_000, "1j"],
    [7 * 86_400_000, "1w"],
  ] as const)
    expect(relativePublicationAge(at, at + delta)).toBe(label)
  expect(relativePublicationAge(at, new Date(2026, 1, 28, 12).getTime())).toBe("1m")
  expect(relativePublicationAge(at, new Date(2026, 3, 30, 11, 59).getTime())).toBe("2m")
  expect(relativePublicationAge(at, new Date(2026, 3, 30, 12).getTime())).toBe("01/2026")
})

test("older open findings remain global when the latest review is clean", async () => {
  const review = s1Review({ createdAt: Date.now() - 60_000, expiresAt: Date.now() + 60_000 })
  const base = fakeSidebar({ review, findings: [finding({ id: "older", severity: "High" })] })
  const { view, settle, frame } = await mount(() => <Sidebar controller={base} />, { width: 39, height: 20 })
  try {
    await settle()
    const lines = frame().split("\n")
    expect(lines[0]).toContain("1●")
    expect(lines.slice(1).join("\n")).not.toContain("1●")
    expect(lines.filter((line) => line.includes("✓"))).toHaveLength(1)
    expect(view.renderer.root.findDescendantById("cb-latest-audit-graph")).toBeUndefined()
    expect(view.renderer.root.findDescendantById("cb-list")).toBeUndefined()
  } finally {
    view.renderer.destroy()
  }
})

test("sidebar uses one minute-boundary clock for its review and clears it on disposal", async () => {
  let now = new Date(2026, 9, 29, 12).getTime()
  const date = spyOn(Date, "now").mockImplementation(() => now)
  const originalTimeout = globalThis.setTimeout
  let tick: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const scheduled: number[] = []
  const timeout = spyOn(globalThis, "setTimeout").mockImplementation(((
    callback: () => void,
    delay: number,
    ...args: unknown[]
  ) => {
    const result = originalTimeout(callback, delay, ...args)
    if (delay > 1000) {
      scheduled.push(delay)
      tick = callback
      timer = result
    }
    return result
  }) as typeof setTimeout)
  const clear = spyOn(globalThis, "clearTimeout")
  let destroy: (() => void) | undefined
  try {
    const review = s1Review({ createdAt: now - 60_000, expiresAt: now + 86_400_000 })
    const base = fakeSidebar({ review })
    const { view, settle, frame } = await mount(() => <Sidebar controller={base} />, { width: 40, height: 20 })
    destroy = () => view.renderer.destroy()
    await settle()
    expect(scheduled).toEqual([60_000])
    expect(frame().match(/1min/g)).toHaveLength(1)
    now += 60_000
    clearTimeout(timer)
    tick!()
    await settle()
    expect(frame().match(/2min/g)).toHaveLength(1)
    const lastTimer = timer
    destroy()
    destroy = undefined
    expect(clear.mock.calls.some(([value]) => value === lastTimer)).toBe(true)
  } finally {
    destroy?.()
    clear.mockRestore()
    timeout.mockRestore()
    date.mockRestore()
  }
})

test("a new session preserves summary and disclosure through delayed events and the real scope poll", async () => {
  const now = Date.now()
  let snapshot: CheckoutSnapshot = {
    checkoutId: "checkout",
    scopeRef: "refs/heads/main",
    revision: 1,
    epoch: 0,
    findings: [finding({ id: "CB-0005" })],
    reviews: [
      s1Review({
        createdAt: now - 60_000,
        expiresAt: now + 86_400_000,
        summary: { ...s1Review().summary, statement: "Retained report summary" },
      }),
    ],
    dispatches: [],
  }
  let emit!: (event: { data: { checkoutId: string; sessionID: string } }) => void
  let readCount = 0
  const [route, setRoute] = createSignal({ type: "session", sessionID: "old-session" })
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
        return async () => {
          if (key === "state.get") {
            readCount++
            return structuredClone(snapshot)
          }
          if (key === "settings.get") return { revision: 1, settings: {}, resolvedBase: "main", reviewers: [] }
          return {}
        }
      },
    },
  )
  let renderSidebar!: (input: { sessionID: string }) => any
  let renderPanel!: (input: { sessionID: string; name: string; width: number }) => any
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
        else renderPanel = render
        return () => {}
      },
    },
  }
  const dispose = createCodeBeaverV2Tui().setup(ctx as never) as () => void
  const { view, settle, click } = await mount(
    () => (
      <box flexDirection="row" height="100%">
        <box width={40}>{renderSidebar({ sessionID: route().sessionID })}</box>
        <box width={80} height="100%">
          {renderPanel({ sessionID: route().sessionID, name: PANEL_NAME, width: 80 })}
        </box>
      </box>
    ),
    { width: 120, height: 30 },
    ctx as never,
  )
  try {
    await settle()
    setRoute({ type: "session", sessionID: "new-session" })
    await settle()
    expect(view.renderer.root.findDescendantById("cb-latest-review")).toBeDefined()
    expect(view.renderer.root.findDescendantById("cb-finding-detail")).toBeDefined()
    // Select the retained review explicitly; All findings has no borrowed report sections.
    await click("cb-latest-review")
    await click("cb-section-summary-toggle")
    const summary = view.renderer.root.findDescendantById("cb-report")
    const body = view.renderer.root.findDescendantById("cb-section-summary-body")!
    expect(body.visible).toBe(false)
    const initialReads = readCount
    await Bun.sleep(2100)
    emit({ data: { checkoutId: "checkout", sessionID: "unseen-sibling" } })
    await settle()
    expect(view.renderer.root.findDescendantById("cb-latest-review")).toBeDefined()
    expect(view.renderer.root.findDescendantById("cb-report") === summary).toBe(true)
    expect(body.visible).toBe(false)
    await Bun.sleep(3100)
    await settle()
    expect(readCount).toBeGreaterThan(initialReads + 1)
    expect(view.renderer.root.findDescendantById("cb-sidebar-empty")).toBeUndefined()
    expect(view.renderer.root.findDescendantById("cb-report") === summary).toBe(true)
    expect(body.visible).toBe(false)
    snapshot = { ...snapshot, revision: 2, findings: [], reviews: [] }
    emit({ data: { checkoutId: "checkout", sessionID: "new-session" } })
    await settle()
    expect(view.renderer.root.findDescendantById("cb-sidebar-empty")).toBeDefined()
  } finally {
    dispose()
    view.renderer.destroy()
  }
}, 10_000)

for (const palette of [theme, lightTheme])
  for (const width of [30, 39, 80])
    test(`sidebar cards collapse absent slots without hiding global findings at ${width}/${palette === theme ? "dark" : "light"}`, async () => {
      const review = s1Review({ createdAt: Date.now() - 60_000, expiresAt: Date.now() + 100_000 })
      const [visible, setVisible] = createSignal(true)
      const base = fakeSidebar()
      const controller = {
        ...base,
        review: () => (visible() ? review : undefined),
      }
      const evidence = JSON.stringify({ review, findings: base.findings() })
      const { view, settle, frame } = await mount(
        () => <Sidebar controller={controller} />,
        { width, height: 25 },
        { theme: palette },
      )
      try {
        await settle()
        const node = (id: string) => view.renderer.root.findDescendantById(id)!
        const top = node("cb-sidebar-actions-row")
        const firstY = node("cb-latest-review").y
        expect(firstY - (top.y + top.height)).toBe(0)
        expect(frame()).toContain("Latest Review")
        expect(frame()).not.toContain("Latest Audit")
        expect(node("cb-latest-review-graph")).toBeDefined()
        expect(node("cb-latest-audit-graph")).toBeUndefined()
        expect(node("cb-latest-audit")).toBeUndefined()
        expect(node("cb-list")).toBeUndefined()
        base.set.selected(["CB-0005"])
        expect(node("cb-quick-dispatch")).toBeUndefined()
        for (const mode of ["loading", "running", "failed"] as const) {
          base.set.mode(mode)
          await settle()
          expect(node("cb-title-graph")).toBeDefined()
          expect(node("cb-latest-review")).toBeDefined()
        }
        base.set.mode("summary")
        setVisible(false)
        await settle()
        expect(node("cb-latest-review")).toBeUndefined()
        expect(node("cb-latest-audit")).toBeUndefined()
        expect(node("cb-sidebar").height).toBe(4)
        expect(JSON.stringify({ review, findings: base.findings() })).toBe(evidence)
      } finally {
        view.renderer.destroy()
      }
    })

test("a clean latest review keeps its tick on the title row instead of a second graph row", async () => {
  const review = s1Review({ summary: { counts: { High: 0, Medium: 0, Low: 0 }, findingIds: [] } })
  const { view, settle, frame } = await mount(() => <Sidebar controller={fakeSidebar({ review, findings: [] })} />, {
    width: 39,
    height: 25,
  })
  try {
    await settle()
    const node = (id: string) => view.renderer.root.findDescendantById(id)!
    expect(node("cb-latest-review").height).toBe(3)
    expect(node("cb-latest-review-graph")).toBeUndefined()
    const title = frame()
      .split("\n")
      .find((row) => row.includes("Latest Review"))!
    expect(title).toContain("✓")
  } finally {
    view.renderer.destroy()
  }
})

for (const presentation of ["panel", "fullscreen"] as const)
  test(`detail rows stay fixed around scrolling evidence in ${presentation}`, async () => {
    const base = fakePanel({ findings: [finding({ id: "CB-0005", problem: "Evidence\n".repeat(100) })] })
    const { view, settle } = await mount(() => <ReviewPanel controller={base} panel={{ width: 60, presentation }} />, {
      width: 60,
      height: 22,
    })
    try {
      await settle()
      const node = (id: string) => view.renderer.root.findDescendantById(id)!
      const navigation = node("cb-finding-navigation")
      const actions = node("cb-finding-toolbar")
      const scroll = node("cb-detail-scroll") as ScrollBoxRenderable
      expect(navigation.y + navigation.height).toBeLessThanOrEqual(scroll.y)
      expect(scroll.y + scroll.height).toBeLessThanOrEqual(actions.y)
      expect(actions.y + actions.height).toBeLessThanOrEqual(22)
      const positions = [navigation.y, actions.y]
      scroll.scrollBy(80)
      await settle()
      expect([navigation.y, actions.y]).toEqual(positions)
      expect(node("cb-prev").y).toBe(node("cb-next").y)
      expect(node("cb-explain").y).toBeGreaterThan(node("cb-prev").y)
      expect(node("cb-finding-position").y).toBe(node("cb-prev").y)
      expect(node("cb-document").y).toBe(node("cb-detail-select").y)
      expect(node("cb-document").y).toBeGreaterThan(node("cb-explain").y)
    } finally {
      view.renderer.destroy()
    }
  })
