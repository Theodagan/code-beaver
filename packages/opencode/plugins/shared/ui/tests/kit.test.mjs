import { expect, test } from "bun:test"
import { jsx } from "@opentui/solid/jsx-runtime"
import { testRender } from "@opentui/solid"
import { createSignal } from "solid-js"
import { buttonStyle, Disclosure, fitItems, joinMeta, labelFor, layoutFor, relativeStamp, role, SEVERITY, SEVERITY_FILLED, SEVERITY_HOLLOW, statusRole, Tabs, truncate } from "../index.mjs"
import { theme } from "../../../../lib/tui-render-test-helpers.mjs"

test("role() maps semantic roles onto V2 tokens and degrades to text.base", () => {
  expect(role(theme, "hot")).toBe("#4fc1ff")
  expect(role(theme, "onHot")).toBe("#001018")
  expect(role(theme, "high")).toBe("#ff5555")
  expect(role(theme, "ok")).toBe("#5fd35f")
  expect(role(theme, "dim")).toBe("#707070")
  expect(role(theme, "line")).toBe("#555555")
  expect(role({ text: { base: "#ffffff" } }, "high")).toBe("#ffffff")
  expect(role(theme, "nope")).toBe("#e0e0e0")
  expect(statusRole(theme, "approved")).toBe("#5fd35f")
  expect(statusRole(theme, "unknown")).toBe("#707070")
})

test("text helpers truncate by code point, join meta and stamp times", () => {
  expect(truncate("abcdef", 4)).toBe("abc…")
  expect(truncate("abc", 4)).toBe("abc")
  expect(truncate("🦫🦫🦫", 2)).toBe("🦫…")
  expect(joinMeta("a", "", undefined, ["b", null], "c")).toBe("a · b · c")
  expect(relativeStamp(1_000, 31_000)).toBe("30s ago")
  expect(relativeStamp(0, 5 * 60_000)).toBe("5m ago")
  expect(relativeStamp(0, 3 * 3_600_000)).toBe("3h ago")
  expect(relativeStamp(undefined)).toBe("")
})

test("severity selection glyphs: filled = selected, hollow = not, one distinct shape per severity", () => {
  expect(SEVERITY_FILLED).toEqual({ High: "●", Medium: "▲", Low: "◆" })
  expect(SEVERITY_FILLED).toBe(SEVERITY)
  expect(SEVERITY_HOLLOW).toEqual({ High: "○", Medium: "△", Low: "◇" })
  expect(Object.isFrozen(SEVERITY_HOLLOW)).toBe(true)
  const all = [...Object.values(SEVERITY_FILLED), ...Object.values(SEVERITY_HOLLOW)]
  expect(new Set(all).size).toBe(6)
  for (const glyph of all) expect([...glyph]).toHaveLength(1)
})

test("layout breakpoints and packing", () => {
  expect([84, 83, 68, 67, 54, 53].map(layoutFor)).toEqual(["wide", "short", "short", "medium", "medium", "grid"])
  expect(fitItems([5, 5, 5], 11, (item) => item)).toEqual({ visible: [5, 5], overflow: 1 })
})

test("buttonStyle: primary is solid at rest, quiet fills on hover, focus rings", () => {
  const on = { enabled: true, hover: false, pressed: false }
  expect(buttonStyle(theme, "primary", on)).toEqual({ bg: "#4fc1ff", fg: "#001018", border: "#4fc1ff" })
  expect(buttonStyle(theme, "primary", { ...on, focused: true }).border).toBe("#e0e0e0")
  expect(buttonStyle(theme, "quiet", on)).toEqual({ bg: "transparent", fg: "#e0e0e0", border: undefined })
  expect(buttonStyle(theme, "quiet", { ...on, hover: true }).bg).not.toBe("transparent")
  expect(buttonStyle(theme, "neutral", { ...on, focused: true })).toEqual({ bg: "transparent", fg: "#e0e0e0", border: "#e0e0e0" })
  expect(labelFor("full", { text: "Go" })).toBe("Go")
  expect(labelFor("icon", { text: "Go" })).toBe("Go")
})

test("Disclosure toggles and Tabs select with counts", async () => {
  const [open, setOpen] = createSignal(false)
  const [tab, setTab] = createSignal("all")
  const setup = await testRender(() => jsx("box", { flexDirection: "column", width: 40, children: [
    jsx(Disclosure, { ctx: { theme }, id: "d", title: () => "Code Beaver", open, onToggle: () => setOpen(!open()), meta: () => "● 1" }),
    jsx(Tabs, { ctx: { theme }, id: "t", items: () => [{ id: "all", label: "All", count: 3 }, { id: "high", label: "High", count: 1 }], selected: tab, onSelect: setTab }),
  ] }), { width: 40, height: 4 })
  await setup.renderOnce()
  expect(setup.captureCharFrame()).toContain("▶ Code Beaver")
  expect(setup.captureCharFrame()).toContain("All · 3")
  const header = setup.renderer.root.findDescendantById("d")
  await setup.mockMouse.click(header.x, header.y)
  await setup.renderOnce()
  expect(setup.captureCharFrame()).toContain("▼ Code Beaver")
  const high = setup.renderer.root.findDescendantById("t-high")
  await setup.mockMouse.click(high.x + 1, high.y)
  expect(tab()).toBe("high")
  setup.renderer.destroy()
})
