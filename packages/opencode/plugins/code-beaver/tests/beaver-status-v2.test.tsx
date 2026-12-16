/** @jsxImportSource @opentui/solid */
import { expect, test, spyOn } from "bun:test"
import { testRender } from "@opentui/solid"
import { PluginContextProvider } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import { BeaverStatus } from "../src/ui/shared/BeaverStatus"
import { miniBeaver, MINI_STEP_MS } from "../src/ui/shared/beaver/mini"
import { theme, lightTheme } from "./native-theme"
import { Sidebar } from "../src/ui/sidebar/Sidebar"
import { fakeSidebar, mount } from "./ui-fixtures-v2"

for (const palette of [theme, lightTheme])
  test(`empty-state copy does not duplicate the title mascot (${palette === theme ? "dark" : "light"})`, async () => {
    const make = (props: { compact?: boolean; mascot?: boolean }) =>
      testRender(
        () => (
          <PluginContextProvider value={{ theme: palette } as unknown as Context}>
            <BeaverStatus {...props} label="Your next finding opens here" message="Click a finding title." />
          </PluginContextProvider>
        ),
        { width: 60, height: 24 },
      )
    const heights: Record<string, number | undefined> = {}
    for (const [name, props] of [
      ["full", {}],
      ["head", { compact: true }],
      ["off", { mascot: false }],
    ] as const) {
      const view = await make(props)
      try {
        await view.renderOnce()
        heights[name] = view.renderer.root.findDescendantById("cb-beaver")?.height
        expect(view.captureCharFrame()).toContain("Your next finding opens here")
      } finally {
        view.renderer.destroy()
      }
    }
    expect(heights).toEqual({ full: undefined, head: undefined, off: undefined })
  })

test("the collapsible sidebar has no banner or mascot animation", async () => {
  const intervals = spyOn(globalThis, "setInterval")
  const clear = spyOn(globalThis, "clearInterval")
  const controller = fakeSidebar({ mode: "loading", display: { mascot: true, motion: true } })
  const view = await testRender(
    () => (
      <PluginContextProvider value={{ theme } as unknown as Context}>
        <Sidebar controller={controller} />
      </PluginContextProvider>
    ),
    { width: 40, height: 24 },
  )
  try {
    await view.renderOnce()
    // The sidebar starts directly with its title.
    expect(view.captureCharFrame()).toContain("▼ Code Beaver")
    expect(view.captureCharFrame()).not.toContain("ᴥ")
    expect(view.renderer.root.findDescendantById("cb-beaver")).toBeUndefined()
    expect(intervals.mock.calls.some((args) => args[1] === MINI_STEP_MS)).toBe(false)
    // Status cue: working animates, failed and clean change the face.
    controller.set.mode("running")
    await view.renderOnce()
    const index = intervals.mock.calls.findIndex((args) => args[1] === MINI_STEP_MS)
    expect(index).toBe(-1)
    controller.set.mode("failed")
    await view.renderOnce()
    expect(view.captureCharFrame()).not.toContain("ᴥ")
  } finally {
    view.renderer.destroy()
    intervals.mockRestore()
    clear.mockRestore()
  }
})

for (const width of [28, 40, 60])
  test(`sidebar starts with its title without a banner at ${width} columns`, async () => {
    const controller = fakeSidebar({ mode: "empty", display: { mascot: true, motion: false } })
    const { view, settle, click } = await mount(() => <Sidebar controller={controller} />, { width, height: 24 })
    try {
      await settle()
      for (let i = 0; i < 2; i++) {
        const header = view.renderer.root.findDescendantById("cb-header")!
        const sidebar = view.renderer.root.findDescendantById("cb-sidebar")!
        expect(header.height).toBe(1)
        expect(header.y).toBe(sidebar.y)
        expect(sidebar.findDescendantById("cb-beaver")).toBeUndefined()
        await click("cb-sidebar-toggle")
        await settle()
      }
    } finally {
      view.renderer.destroy()
    }
  })

test("the mini beaver: faces per state, the pixel-art setting hides it", async () => {
  expect(miniBeaver("idle")).toBe("•ᴥ•")
  expect([miniBeaver("working", 0), miniBeaver("working", 1), miniBeaver("working", 2)]).toEqual(["•ᴥ•", "•ᴥ◦", "•ᴥ•"])
  expect(miniBeaver("failed")).toBe("×ᴥ×")
  expect(miniBeaver("clean")).toBe("^ᴥ^")
  const controller = fakeSidebar({ mode: "summary", display: { mascot: false, motion: true } })
  const view = await testRender(
    () => (
      <PluginContextProvider value={{ theme } as unknown as Context}>
        <Sidebar controller={controller} />
      </PluginContextProvider>
    ),
    { width: 40, height: 24 },
  )
  try {
    await view.renderOnce()
    expect(view.captureCharFrame()).not.toContain("ᴥ")
  } finally {
    view.renderer.destroy()
  }
})

test("the running card's clock and the title face stop when the review settles", async () => {
  const intervals = spyOn(globalThis, "setInterval")
  const clear = spyOn(globalThis, "clearInterval")
  const controller = fakeSidebar({ mode: "running", display: { mascot: true, motion: true } })
  const view = await testRender(
    () => (
      <PluginContextProvider value={{ theme } as unknown as Context}>
        <Sidebar controller={controller} />
      </PluginContextProvider>
    ),
    { width: 40, height: 30 },
  )
  try {
    await view.renderOnce()
    const handles = (ms: number) =>
      intervals.mock.calls.flatMap((args, i) => (args[1] === ms ? [intervals.mock.results[i].value] : []))
    expect(handles(MINI_STEP_MS)).toHaveLength(0)
    expect(handles(1000)).toHaveLength(1)
    controller.set.mode("summary")
    await view.renderOnce()
    for (const handle of [...handles(MINI_STEP_MS), ...handles(1000)])
      expect(clear.mock.calls.some(([id]) => id === handle)).toBe(true)
  } finally {
    view.renderer.destroy()
    intervals.mockRestore()
    clear.mockRestore()
  }
})
