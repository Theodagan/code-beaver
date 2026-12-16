/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { Toolbar } from "../src/ui/shared/Toolbar"
import { Button } from "../src/ui/shared/Controls"
import { buttonCaption, cells, fitToolbar } from "../src/ui/state/toolbar-layout"
import { presentationState, sidebarMode } from "../src/ui/state/sidebar-model"
import type { CheckoutSnapshot } from "../src/ui/state/workspace-controller"
import { ReviewPanel } from "../src/ui/panel/ReviewPanel"
import { Sidebar } from "../src/ui/sidebar/Sidebar"
import { fakePanel, fakeSidebar, finding, mount, s1Review } from "./ui-fixtures-v2"
import { lightTheme, theme } from "./native-theme"
import { createCodeBeaverApp } from "../src/ui/app"
import { createWorkspaceController } from "../src/ui/state/workspace-controller"

test("toolbar budgets exact terminal cells: full, short, icons, compact padding and gaps", () => {
  const items = [
    { label: "Previous finding", short: "Prev", icon: "←", priority: 1 },
    { label: "Dispatch finding", short: "Fix", icon: "➜", priority: 3 },
    { label: "Explain finding", short: "Explain", icon: "↗" },
  ]
  const full = fitToolbar(items, 200)
  expect(fitToolbar(items, full.width).labels).toEqual(items.map((item) => item.label))
  const short = fitToolbar(items, full.width - 1)
  expect(short.labels).toEqual([items[0].label, items[1].label, "Explain"])
  const allShortWidth = fitToolbar(
    items.map((item) => ({ ...item, label: item.short })),
    200,
  ).width
  expect(fitToolbar(items, allShortWidth).labels).toEqual(["Prev", "Fix", "Explain"])
  expect(fitToolbar(items, 17).labels).toEqual(["", "", ""])
  expect(fitToolbar(items, 11)).toMatchObject({ padding: 0, gap: 1, width: 11, fits: true })
  expect(fitToolbar(items, 9)).toMatchObject({ padding: 0, gap: 0, width: 9, fits: true })
  expect(fitToolbar(items, 8).fits).toBe(false)
  expect(cells("界")).toBe(2)
  expect(cells("e\u0301")).toBe(1)
  expect(buttonCaption("✕", "")).toBe("✕")
  expect(buttonCaption("✕", "Close")).toBe("✕ Close")
})

test("finding toolbar collapses Check directly to its icon before other labels", () => {
  const items = [
    { label: "Check", short: "", icon: "↻", priority: 0 },
    { label: "Set as context", short: "Context", icon: "⊕", priority: 2 },
    { label: "Explain", icon: "↗", priority: 2 },
    { label: "Refresh history", short: "History", icon: "🕒", priority: 1 },
  ]
  const full = fitToolbar(items, 200)
  expect(fitToolbar(items, full.width - 1).labels).toEqual(["", "Set as context", "Explain", "Refresh history"])
})

for (const palette of [theme, lightTheme])
  for (const icon of ["✕", "⤢", "界"])
    test(`icon-only ${icon} is centered at natural and grow widths in ${palette === theme ? "dark" : "light"}`, async () => {
      const { view, settle, frame } = await mount(
        () => (
          <box flexDirection="row" gap={1}>
            <Button id="natural" icon={icon} label="" onPress={() => {}} />
            <Button id="grow" icon={icon} label="" grow onPress={() => {}} />
            <Button id="disabled" icon={icon} label="" disabled onPress={() => {}} />
          </box>
        ),
        { width: 32, height: 4 },
        { theme: palette },
      )
      try {
        await settle()
        for (const id of ["natural", "grow", "disabled"]) {
          const node = view.renderer.root.findDescendantById(id)!
          expect(node.height).toBe(3)
          const row = frame().split("\n")[1]
          // Natural/disabled captions must have exactly symmetric spaces. Grow may have
          // one unavoidable extra cell when the remaining width has odd parity.
          const content = row.split("│")[id === "natural" ? 1 : id === "grow" ? 3 : 5]
          const [left, right] = content.split(icon)
          expect(Math.abs(cells(left) - cells(right))).toBeLessThanOrEqual(id === "grow" ? 1 : 0)
        }
        expect(frame()).toContain(`│ ${icon} │`)
      } finally {
        view.renderer.destroy()
      }
    })

test("toolbar resizes without remounting focused controls and reveals full keyboard labels", async () => {
  const [width, setWidth] = createSignal(100)
  let presses = 0
  const { view, settle, frame } = await mount(
    () => (
      <Toolbar
        id="adaptive"
        width={width()}
        actions={[
          { id: "context", label: "Set as context", short: "Context", icon: "⊕", onPress: () => presses++ },
          { id: "dispatch", label: "Dispatch finding", short: "Fix", icon: "➜", onPress: () => presses++ },
        ]}
      />
    ),
    { width: 100, height: 6 },
  )
  try {
    await settle()
    const node = view.renderer.root.findDescendantById("context")!
    node.focus()
    for (const budget of [35, 25, 11, 7, 100]) {
      setWidth(budget)
      await settle(1)
      expect(view.renderer.root.findDescendantById("context")).toBe(node)
      expect(node.focused).toBe(true)
      const next = view.renderer.root.findDescendantById("dispatch")!
      expect(next.y).toBe(node.y)
      expect(next.x + next.width).toBeLessThanOrEqual(budget)
      expect(frame()).toContain("Set as context")
    }
    view.mockInput.pressKey("RETURN")
    expect(presses).toBe(1)
  } finally {
    view.renderer.destroy()
  }
})

test("presentation priority and last-open-finding lifecycle ignore retained historical bytes", () => {
  const base = {
    revision: 1,
    findings: [finding({ id: "CB-0005", title: "Example" })],
    reviews: [s1Review()],
    dispatches: [],
  } as CheckoutSnapshot
  const input = { snapshot: base, loading: false, launcherOpen: false, showPrevious: false }
  expect(presentationState(input)).toBe("open")
  for (const state of ["fixed", "ignored", "deferred"] as const) {
    const snapshot = { ...base, findings: [finding({ id: "CB-0005", title: "Example", state })] }
    expect(presentationState({ ...input, snapshot })).toBe("empty")
    expect(sidebarMode({ ...input, snapshot })).toBe("empty")
    expect(snapshot.reviews).toHaveLength(1)
  }
  expect(presentationState({ ...input, loading: true })).toBe("loading")
  expect(sidebarMode({ ...input, loading: true })).toBe("loading")
  expect(presentationState({ ...input, failure: "unavailable" })).toBe("failed")
  expect(
    presentationState({
      ...input,
      snapshot: { ...base, findings: [], reviewRequests: [{ id: "r", status: "running", createdAt: 1 } as never] },
    }),
  ).toBe("running")
})

test("sidebar keeps retained preview cards while panel requires explicit historical inspection when empty", async () => {
  const item = finding({ id: "CB-0005", title: "Example" })
  const base = fakePanel({ view: "report", findings: [item] })
  const sidebar = fakeSidebar({ findings: [item], display: { mascot: true, motion: false } })
  const [state, setState] = createSignal<"open" | "empty" | "loading" | "failed" | "running">("open")
  const [inspection, setInspection] = createSignal<"report" | "finding">()
  const panel = {
    ...base,
    presentationState: state,
    inspection,
    display: () => ({ mascot: true, motion: false }),
    openRetainedReport: () => {
      setInspection("report")
      base.setView("report")
    },
    resolved: () => {
      setInspection("finding")
      base.openFinding("CB-0005")
    },
  }
  const { view, settle, click, frame } = await mount(
    () => (
      <box flexDirection="row">
        <box width={40}>
          <Sidebar
            controller={{
              ...sidebar,
              mode: () => (state() === "open" ? "summary" : state()),
              presentationState: state,
            }}
          />
        </box>
        <box width={84}>
          <ReviewPanel controller={panel} sidebar={sidebar} panel={{ width: 84 }} />
        </box>
      </box>
    ),
    { width: 124, height: 45 },
  )
  try {
    await settle()
    expect(view.renderer.root.findDescendantById("cb-latest-review")).toBeDefined()
    expect(view.renderer.root.findDescendantById("cb-report-card")).toBeDefined()
    setState("empty")
    sidebar.set.findings([])
    await settle()
    expect(view.renderer.root.findDescendantById("cb-summary")).toBeUndefined()
    expect(view.renderer.root.findDescendantById("cb-report-card")).toBeUndefined()
    expect(view.renderer.root.findDescendantById("cb-latest-review")).toBeDefined()
    expect(view.renderer.root.findDescendantById("cb-panel-empty")).toBeDefined()
    expect(view.renderer.root.findDescendantById("cb-beaver")).toBeUndefined()
    await click("cb-workspace-summary")
    expect(frame()).toContain("Retained review")
    expect(view.renderer.root.findDescendantById("cb-report-card")).toBeDefined()
    setInspection(undefined)
    await settle()
    await click("cb-recently-resolved")
    expect(frame()).toContain("CB-0005")
    for (const next of ["loading", "running", "failed"] as const) {
      setState(next)
      await settle()
      expect(view.renderer.root.findDescendantById("cb-finding-toolbar")).toBeUndefined()
      expect(view.renderer.root.findDescendantById("cb-report-card")).toBeUndefined()
      expect(frame()).not.toContain("No open findings")
    }
  } finally {
    view.renderer.destroy()
  }
})

for (const mascot of [true, false])
  test(`empty split workspace has no banner or mascot (legacy setting ${mascot})`, async () => {
    const sidebar = fakeSidebar({ mode: "empty", findings: [], display: { mascot, motion: false } })
    const panel = {
      ...fakePanel({ findings: [] }),
      presentationState: () => "empty" as const,
      display: () => ({ mascot, motion: false }),
    }
    const { view, settle } = await mount(
      () => <ReviewPanel controller={panel} sidebar={sidebar} panel={{ presentation: "fullscreen", width: 160 }} />,
      { width: 160, height: 45 },
    )
    try {
      await settle()
      const list = view.renderer.root.findDescendantById("cb-workspace-list")!
      const detail = view.renderer.root.findDescendantById("cb-workspace-detail")!
      expect(list.findDescendantById("cb-sidebar-empty")).toBeDefined()
      expect(list.findDescendantById("cb-beaver")).toBeUndefined()
      expect(detail.findDescendantById("cb-panel-empty")).toBeDefined()
      expect(detail.findDescendantById("cb-beaver")).toBeUndefined()
    } finally {
      view.renderer.destroy()
    }
  })

test("real app invalidates explicit historical inspection on branch, reset and session changes", async () => {
  let snapshot: CheckoutSnapshot = {
    revision: 1,
    checkoutId: "checkout",
    scopeRef: "refs/heads/a",
    epoch: 0,
    findings: [finding({ id: "CB-0005", title: "Example", state: "fixed" })],
    reviews: [s1Review()],
    dispatches: [],
  }
  const rpc = { "state.get": async () => structuredClone(snapshot) }
  const workspace = createWorkspaceController(rpc as never)
  workspace.navigate("parent")
  await workspace.refresh()
  const app = createCodeBeaverApp({ theme, ui: { panel: { open: () => true } } } as never, rpc as never, workspace, {
    display: () => ({ mascot: true, motion: false }),
    settings: () => undefined,
    refreshSettings: async () => {},
  })
  try {
    expect(app.panel.presentationState?.()).toBe("empty")
    expect(app.sidebar.mode()).toBe("empty")
    app.panel.openRetainedReport?.()
    await workspace.refresh()
    expect(app.panel.inspection?.()).toBe("report")
    expect(app.panel.view()).toBe("report")
    for (const change of [{ scopeRef: "refs/heads/b" }, { epoch: 1 }]) {
      app.panel.openRetainedReport?.()
      expect(app.panel.inspection?.()).toBe("report")
      expect(app.panel.view()).toBe("report")
      snapshot = { ...snapshot, ...change, revision: snapshot.revision + 1 }
      await workspace.refresh()
      expect(app.panel.inspection?.()).toBeUndefined()
      expect(app.panel.view()).toBe("report")
      expect(snapshot.reviews).toHaveLength(1)
    }
    app.panel.openFinding("CB-0005")
    expect(app.panel.inspection?.()).toBe("finding")
    expect(app.panel.finding()?.state).toBe("fixed")
    workspace.navigate("other")
    app.onNavigate()
    await workspace.refresh()
    expect(app.panel.inspection?.()).toBeUndefined()
    expect(app.panel.finding()).toBeUndefined()
  } finally {
    app.dispose()
    workspace.dispose()
  }
})
