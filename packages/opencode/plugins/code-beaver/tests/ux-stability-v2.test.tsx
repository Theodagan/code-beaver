/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { ReviewPanel } from "../src/ui/panel/ReviewPanel"
import { fakePanel, finding, mount } from "./ui-fixtures-v2"

for (const width of [45, 84, 160])
  test(`finding toolbars keep their height at ${width} columns`, async () => {
    const c = fakePanel()
    const { view, settle } = await mount(() => <ReviewPanel controller={c} panel={{ width }} />, {
      width,
      height: 28,
    })
    try {
      await settle(3)
      const node = (id: string) => view.renderer.root.findDescendantById(id)!
      // Captions may shorten as the terminal narrows; rows must not.
      expect(node("cb-finding-navigation").height).toBe(1)
      expect(node("cb-finding-toolbar-row").height).toBe(3)
    } finally {
      view.renderer.destroy()
    }
  })

test("detail chrome stays put for short and long findings at a fixed width", async () => {
  const size = { width: 84, height: 48 }
  const short = fakePanel({ findings: [finding({ id: "CB-0005", problem: "One line." })] })
  const long = fakePanel({ findings: [finding({ id: "CB-0005", problem: "Evidence\n".repeat(100) })] })
  const shortView = await mount(() => <ReviewPanel controller={short} />, size)
  const longView = await mount(() => <ReviewPanel controller={long} />, size)
  try {
    await shortView.settle(3)
    await longView.settle(3)
    const at = (mounted: typeof shortView, id: string) => mounted.view.renderer.root.findDescendantById(id)!
    for (const id of ["cb-finding-navigation", "cb-finding-toolbar"]) {
      expect(at(longView, id).y).toBe(at(shortView, id).y)
      expect(at(longView, id).height).toBe(at(shortView, id).height)
    }
  } finally {
    shortView.view.renderer.destroy()
    longView.view.renderer.destroy()
  }
})
