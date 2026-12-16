/** @jsxImportSource @opentui/solid */
import { describe, expect, test } from "bun:test"
import type { ScrollBoxRenderable, SelectRenderable } from "@opentui/core"
import { Sidebar } from "../src/ui/sidebar/Sidebar"
import { finding, fakeSidebar, mount, s1Findings } from "./ui-fixtures-v2"
import {
  barWidths,
  findingFiles,
  groupFindings,
  leftTruncate,
  statusCell,
  type GroupBy,
} from "../src/ui/state/grouping"
import { failureOf, sidebarMode } from "../src/ui/state/sidebar-model"
import type { CheckoutSnapshot } from "../src/ui/state/workspace-controller"

const lines = (frame: string) => frame.split("\n")

for (const width of [18, 30, 80])
  test(`persistent sidebar has only a graph and nonzero open legend at ${width} columns`, async () => {
    const c = fakeSidebar({
      findings: [
        finding({ id: "CB-0001", severity: "High" }),
        finding({ id: "CB-0002", severity: "High", state: "fixed" }),
        finding({ id: "CB-0003", severity: "Low", state: "ignored" }),
      ],
    })
    const { view, settle, frame } = await mount(() => <Sidebar controller={c} />, { width, height: 28 })
    try {
      await settle()
      expect(view.renderer.root.findDescendantById("cb-findings-recap")).toBeUndefined()
      expect(view.renderer.root.findDescendantById("cb-list")).toBeUndefined()
      expect(view.renderer.root.findDescendantById("cb-open-workspace")).toBeUndefined()
      if (width >= 30) {
        expect(frame().split("\n")[0]).toContain("1●")
        expect(frame()).not.toMatch(/0 (Med|Low)/)
      }
    } finally {
      view.renderer.destroy()
    }
  })

describe("wireframe S rows and glyph checkboxes", () => {
  test("the filled glyph is selected; the glyph toggles without opening, the title opens", async () => {
    const c = fakeSidebar()
    const { view, settle, click, frame } = await mount(() => <Sidebar controller={c} embedded />, {
      width: 40,
      height: 26,
    })
    try {
      await settle()
      expect(frame()).toContain("[○] Keep snapshot evidence immutable")
      await click("cb-glyph-CB-0005")
      expect([...c.selected()]).toEqual(["CB-0005"])
      expect(frame()).toContain("[●] Keep snapshot evidence immutable")
      expect(c.calls.some((call) => call.name === "openFinding")).toBe(false)
      expect(frame()).toContain("1 selected · 1 steered")
      await click("cb-glyph-CB-0006")
      expect(frame()).toContain("[▲] Keep Explain inside narrow rows")
      await click("cb-glyph-CB-0007")
      expect(frame()).toContain("[◆] Make focus visible on actions")
      expect(frame()).toContain("3 selected · 1 steered")
      await click("cb-title-CB-0008")
      expect(c.calls.filter((call) => call.name === "openFinding").map((call) => call.args)).toEqual([["CB-0008"]])
      expect(c.selected().has("CB-0008")).toBe(false)
      // The current row is the panel's finding: selected background, still one line.
      const row = view.renderer.root.findDescendantById("cb-row-CB-0008")!
      expect(row.height).toBe(1)
      await click("cb-glyph-CB-0005")
      expect(frame()).toContain("[○] Keep snapshot evidence immutable")
      await click("cb-clear")
      expect(c.selected().size).toBe(0)
      expect(frame()).toContain("New review ▸")
    } finally {
      view.renderer.destroy()
    }
  })

  test("rows carry no finding IDs or line ranges, and long titles end in …", async () => {
    const c = fakeSidebar({
      findings: [
        ...s1Findings(),
        finding({ id: "CB-0042", title: "A very long title that cannot possibly fit in a forty column sidebar" }),
      ],
    })
    const { view, settle, frame } = await mount(() => <Sidebar controller={c} embedded />, { width: 40, height: 30 })
    try {
      await settle()
      const text = frame()
      for (const id of ["CB-0005", "CB-0006", "CB-0007", "CB-0008", "CB-0042"]) expect(text).not.toContain(id)
      for (const range of ["244", "268", "301", "119", "L1", ":12"]) expect(text).not.toContain(range)
      const row = lines(text).find((line) => line.includes("[○] A very long title"))!
      expect(row.endsWith("…")).toBe(true)
      expect([...row].length).toBeLessThanOrEqual(40)
      for (const line of lines(text)) expect([...line].length).toBeLessThanOrEqual(40)
    } finally {
      view.renderer.destroy()
    }
  })
})

test("roomy selector spans both rows and its right edge toggles without opening", async () => {
  const c = fakeSidebar()
  const { view, settle } = await mount(() => <Sidebar controller={c} embedded roomy />, { width: 50, height: 35 })
  try {
    await settle()
    const glyph = view.renderer.root.findDescendantById("cb-glyph-CB-0005")!
    expect([glyph.width, glyph.height]).toEqual([3, 2])
    await view.mockMouse.click(glyph.x + 2, glyph.y + 1)
    await settle()
    expect(c.selected().has("CB-0005")).toBe(true)
    expect(c.calls.some((call) => call.name === "openFinding")).toBe(false)
  } finally {
    view.renderer.destroy()
  }
})

describe("group by", () => {
  const cases: [GroupBy, RegExp[], string[]][] = [
    ["severity", [/^HIGH\s+2$/m, /^MEDIUM\s+1$/m, /^LOW\s+1$/m], []],
    ["file", [/storage\/checkout-store\.ts\s+2$/m, /FindingsSidebar\.tsx\s+1$/m, /^SEVERAL FILES\s+1$/m], ["HIGH"]],
    ["type", [/^BUG\s+2$/m, /^LOGIC\s+1$/m, /^STANDARDS\s+1$/m], ["HIGH", "SEVERAL FILES"]],
    ["none", [], ["HIGH", "BUG", "SEVERAL FILES", "MEDIUM"]],
  ]
  for (const [by, present, absent] of cases)
    test(`${by}: headers are the label and a right-aligned count`, async () => {
      const c = fakeSidebar()
      c.setGroupBy(by)
      const { view, settle, frame } = await mount(() => <Sidebar controller={c} embedded />, { width: 40, height: 26 })
      try {
        await settle()
        const text = frame()
        for (const pattern of present) expect(text).toMatch(pattern)
        for (const label of absent) expect(text).not.toContain(label)
        expect(text).toContain(`Group: ${by[0].toUpperCase()}${by.slice(1)} ▼`)
        // Every finding is listed exactly once, whatever the grouping.
        for (const title of ["Keep snapshot evidence immutable", "Make focus visible on actions"])
          expect(text.split(title)).toHaveLength(2)
        if (by === "file") expect(text).toMatch(/\[◇\] Make focus visible on actions\s+\+2$/m)
        else expect(text).not.toContain("+2")
      } finally {
        view.renderer.destroy()
      }
    })

  test("a long file group truncates from the left and keeps a two-cell count of 13", async () => {
    const file = "plugins/code-beaver/src/modules/findings/adapters/driven/storage/checkout-store.ts"
    const many = Array.from({ length: 13 }, (_, i) => finding({ id: `CB-${100 + i}`, title: `Finding ${i}`, file }))
    const c = fakeSidebar({ findings: many })
    c.setGroupBy("file")
    const { view, settle, frame } = await mount(() => <Sidebar controller={c} embedded />, { width: 40, height: 36 })
    try {
      await settle()
      const header = lines(frame()).find((line) => line.endsWith("13"))!
      expect(header).toMatch(/^…\/.*storage\/checkout-store\.ts\s+13$/)
      expect([...header].length).toBe(40)
      expect(header).toContain("checkout-store.ts 13".replace(" ", header.match(/\.ts(\s+)13/)![1]))
      // The list is bounded (20 rows) and scrolls.
      expect(view.renderer.root.findDescendantById("cb-list")!.height).toBe(14)
    } finally {
      view.renderer.destroy()
    }
  })

  test("pure grouping: several files never duplicate, and labels keep their end", () => {
    expect(findingFiles("a.ts, b.ts;c.ts")).toEqual(["a.ts", "b.ts", "c.ts"])
    expect(findingFiles("a.ts")).toEqual(["a.ts"])
    const groups = groupFindings(s1Findings(), "file")
    expect(groups.map((group) => group.label)).toEqual([
      "src/modules/findings/adapters/driven/storage/checkout-store.ts",
      "src/ui/sidebar/FindingsSidebar.tsx",
      "SEVERAL FILES",
    ])
    expect(groups.flatMap((group) => group.findings).length).toBe(4)
    expect(leftTruncate("src/a/storage/checkout-store.ts", 27)).toBe("…/storage/checkout-store.ts")
    expect(leftTruncate("averyveryverylongfilename.ts", 10)).toBe("…lename.ts")
    expect(leftTruncate("short.ts", 20)).toBe("short.ts")
    expect(barWidths({ High: 2, Medium: 1, Low: 1 }, 36)).toEqual({ High: 18, Medium: 9, Low: 9 })
    expect(barWidths({ High: 50, Medium: 0, Low: 1 }, 10)).toEqual({ High: 9, Medium: 0, Low: 1 })
  })

  test("status cell: run status, then sent, then steered, then +N under File", () => {
    const [steered, plain, , several] = s1Findings()
    const none = { runs: {}, sent: new Set<string>() }
    expect(statusCell(steered, "severity", none)).toEqual({ text: "✎", tone: "focus" })
    expect(statusCell(plain, "severity", none)).toBeUndefined()
    expect(statusCell(plain, "severity", { runs: {}, sent: new Set([plain.id]) })).toEqual({ text: "◐", tone: "focus" })
    expect(statusCell(plain, "severity", { runs: { [plain.id]: "running" }, sent: new Set() })!.text).toBe("◐")
    expect(statusCell(plain, "severity", { runs: { [plain.id]: "completed" }, sent: new Set() })!.text).toBe("done")
    expect(statusCell(plain, "severity", { runs: { [plain.id]: "failed" }, sent: new Set() })!.text).toBe("✕")
    expect(statusCell(several, "file", none)).toEqual({ text: "+2", tone: "dim" })
    expect(statusCell(several, "severity", none)).toBeUndefined()
  })
})

describe("overlays (§2)", () => {
  test("Group ▼ opens an absolute <select> overlay that chooses and closes", async () => {
    const c = fakeSidebar()
    const { view, settle, click, frame } = await mount(() => <Sidebar controller={c} embedded />, {
      width: 40,
      height: 26,
    })
    try {
      await settle()
      await click("cb-group-by")
      const text = frame()
      expect(text).toContain("▶ Severity")
      expect(text).toContain("File")
      expect(text).toContain("Type")
      expect(text).toContain("None")
      const select = view.renderer.root.findDescendantById("cb-group-menu-select") as SelectRenderable
      // Mouse: the second option row is "File".
      await view.mockMouse.click(select.x + 2, select.y + 1)
      await settle(1)
      expect(c.calls.find((call) => call.name === "setGroupBy")!.args).toEqual(["file"])
      expect(view.renderer.root.findDescendantById("cb-group-menu")).toBeUndefined()
      expect(frame()).toContain("Group: File ▼")
      // Keyboard: ↓ then Enter.
      await click("cb-group-by")
      view.mockInput.pressArrow("down")
      view.mockInput.pressEnter()
      await settle(1)
      expect(c.groupBy()).toBe("type")
      // A click outside closes without choosing.
      await click("cb-group-by")
      await click("cb-header")
      expect(view.renderer.root.findDescendantById("cb-group-menu")).toBeUndefined()
      expect(c.groupBy()).toBe("type")
    } finally {
      view.renderer.destroy()
    }
  })

  test("••• keeps Export, Restore ignored (n) and Settings without a separate diff action", async () => {
    const c = fakeSidebar()
    const { view, settle, click, frame } = await mount(() => <Sidebar controller={c} />, { width: 40, height: 26 })
    try {
      await settle()
      await click("cb-more")
      const text = frame()
      expect(text).toContain("Open workspace ↗")
      expect(text).not.toContain("Review diff in browser ↗")
      expect(text).toContain("Export report…")
      expect(text).toContain("Resolved & export…")
      expect(text).toContain("Restore ignored (1)")
      expect(text).toContain("Settings…")
      const select = view.renderer.root.findDescendantById("cb-more-menu-select") as SelectRenderable
      await view.mockMouse.click(select.x + 2, select.y + 4)
      await settle(1)
      expect(c.calls.find((call) => call.name === "more")!.args).toEqual(["settings"])
    } finally {
      view.renderer.destroy()
    }
  })

  test("the overlay is not clipped inside a host sidebar scrollbox with room under it", async () => {
    const c = fakeSidebar()
    const { view, settle, click, frame } = await mount(
      () => (
        <scrollbox id="host" height={30} scrollY scrollX={false} horizontalScrollbarOptions={{ height: 0 }}>
          <Sidebar controller={c} />
          <text>Neighbor after</text>
        </scrollbox>
      ),
      { width: 40, height: 30 },
    )
    try {
      await settle()
      await click("cb-more")
      const menu = view.renderer.root.findDescendantById("cb-more-menu")!
      expect(menu.height).toBe(7)
      expect(frame()).toContain("Settings…")
      expect(frame()).toContain("╰")
    } finally {
      view.renderer.destroy()
    }
  })

  test("the flag (or too little room) falls back to dialog.select", async () => {
    const asked: any[] = []
    const ctx = {
      ui: {
        dialog: {
          select: async (input: any) => {
            asked.push(input)
            return "none"
          },
        },
      },
    }
    const c = fakeSidebar()
    const { view, settle, click } = await mount(
      () => <Sidebar controller={c} menus="dialog" embedded />,
      {
        width: 40,
        height: 26,
      },
      ctx as never,
    )
    try {
      await settle()
      await click("cb-group-by")
      await settle(1)
      expect(asked[0].title).toBe("Group by")
      expect(asked[0].options.map((option: any) => option.title)).toEqual(["Severity", "File", "Type", "None"])
      expect(view.renderer.root.findDescendantById("cb-group-menu")).toBeUndefined()
      expect(c.groupBy()).toBe("none")
    } finally {
      view.renderer.destroy()
    }
  })
})

describe("quick dispatch (S2)", () => {
  test("segmented target, Review in panel and Dispatch", async () => {
    const c = fakeSidebar()
    c.set.selected(["CB-0005", "CB-0008"])
    const { view, settle, click, frame } = await mount(() => <Sidebar controller={c} embedded />, {
      width: 40,
      height: 30,
    })
    try {
      await settle()
      expect(frame()).toContain("▐ Plan ▌ Build")
      await click("cb-target-task")
      expect(c.target()).toBe("task")
      expect(frame()).toContain(" Plan▐ Build ▌")
      await click("cb-review-in-panel")
      await click("cb-dispatch")
      expect(c.calls.map((call) => call.name)).toEqual(["setTarget", "openDispatchSheet", "openDispatchSheet"])
    } finally {
      view.renderer.destroy()
    }
  })

  test("Sent N to … replaces the footer after Dispatch", async () => {
    const c = fakeSidebar()
    c.set.confirmation("Sent 2 to Build")
    const { view, settle, frame } = await mount(() => <Sidebar controller={c} embedded />, { width: 40, height: 30 })
    try {
      await settle()
      expect(frame()).toContain("✓ Sent 2 to Build")
      expect(frame()).not.toContain("New review ▸")
    } finally {
      view.renderer.destroy()
    }
  })
})

describe("modes", () => {
  test("loading, clean summary, launcher with Back to review, and failed actions", async () => {
    const c = fakeSidebar({ mode: "loading" })
    let pickerOpened = 0
    const { view, settle, click, frame } = await mount(
      () => <Sidebar controller={{ ...c, chooseCapturedDiff: () => pickerOpened++ }} />,
      { width: 40, height: 30 },
    )
    try {
      await settle()
      expect(frame()).toContain("Loading workspace")
      c.set.mode("summary")
      c.set.findings([])
      c.set.mode("empty")
      await settle()
      expect(frame()).toContain("Latest Review")
      expect(
        frame()
          .split("\n")
          .find((row) => row.includes("Latest Review")),
      ).toContain("✓")
      expect(view.renderer.root.findDescendantById("cb-latest-review-graph")).toBeUndefined()
      expect(frame()).toContain("Review")
      await click("cb-new-review")
      expect(view.renderer.root.findDescendantById("cb-open-report")).toBeUndefined()
      await click("cb-sidebar-code")
      expect(pickerOpened).toBe(1)
      expect(view.renderer.root.findDescendantById("cb-summary-chat")).toBeUndefined()
      c.set.mode("failed")
      c.set.failure({ title: "Review could not start", message: "Base origin/mian doesn't resolve.", base: true })
      await settle()
      await click("cb-choose-base")
      await click("cb-retry")
      expect(c.calls.map((call) => call.name)).toEqual(["showLauncher", "chooseBase", "retry"])
    } finally {
      view.renderer.destroy()
    }
  })

  test("a prominent three-row Panel launcher sits next to the menu", async () => {
    const c = fakeSidebar()
    const { view, settle, click, frame } = await mount(() => <Sidebar controller={c} />, { width: 40, height: 24 })
    try {
      await settle()
      expect(frame()).toContain("◨ Panel")
      expect(view.renderer.root.findDescendantById("cb-open-panel")!.height).toBe(3)
      expect(frame()).not.toContain("Panel ▸")
      await click("cb-open-panel")
      expect(c.calls.map((call) => call.name)).toContain("openPanel")
    } finally {
      view.renderer.destroy()
    }
  })

  test("in the launcher the scope and ••• dropdowns open as overlays, not dialogs", async () => {
    const c = fakeSidebar({ mode: "launcher", review: undefined, findings: [] })
    const { view, settle, click } = await mount(() => <Sidebar controller={c} />, { width: 40, height: 24 })
    try {
      await settle()
      await click("cb-scope-menu")
      expect(view.renderer.root.findDescendantById("cb-scope-menu-overlay")).toBeDefined()
      await click("cb-menu-backdrop")
      await click("cb-launcher-more")
      expect(view.renderer.root.findDescendantById("cb-more-menu")).toBeDefined()
    } finally {
      view.renderer.destroy()
    }
  })

  test("launcher: scope menu, base link, Review changes, Change ▸ base link", async () => {
    const c = fakeSidebar({ mode: "launcher" })
    const { view, settle, click, frame } = await mount(() => <Sidebar controller={c} />, { width: 40, height: 32 })
    try {
      await settle()
      expect(frame()).toContain("Back to review ✕")
      expect(frame()).toContain("All changes ▼")
      await click("cb-change-base")
      await click("cb-review-in-chat")
      await click("cb-back-to-review")
      expect(c.calls.map((call) => [call.name, ...call.args])).toEqual([["changeBase"], ["start"], ["closeLauncher"]])
    } finally {
      view.renderer.destroy()
    }
  })

  test("running: Show in chat, Stop review and Previous review ▸", async () => {
    const c = fakeSidebar({ mode: "running" })
    const { view, settle, click } = await mount(() => <Sidebar controller={c} />, { width: 40, height: 20 })
    try {
      await settle()
      expect(view.renderer.root.findDescendantById("cb-show-in-chat")).toBeUndefined()
      await click("cb-stop-review")
      await click("cb-previous-review")
      expect(c.calls.map((call) => call.name)).toEqual(["stopReview", "showPrevious"])
    } finally {
      view.renderer.destroy()
    }
  })

  test("mode rules: failure first, running unless the previous review is shown, launcher without results", () => {
    const base = { revision: 1, findings: [], reviews: [], dispatches: [] } as unknown as CheckoutSnapshot
    const running = { ...base, reviewRequests: [{ id: "r", status: "running", createdAt: 1 }] } as CheckoutSnapshot
    expect(sidebarMode({ loading: true, launcherOpen: false, showPrevious: false })).toBe("loading")
    expect(sidebarMode({ snapshot: base, loading: false, launcherOpen: false, showPrevious: false })).toBe("empty")
    expect(sidebarMode({ snapshot: running, loading: false, launcherOpen: false, showPrevious: false })).toBe("running")
    const withFindings = { ...running, findings: s1Findings() }
    expect(sidebarMode({ snapshot: withFindings, loading: false, launcherOpen: false, showPrevious: true })).toBe(
      "summary",
    )
    const failure = failureOf(base, { launchError: "Base origin/mian doesn't resolve.", dismissed: new Set() })
    expect(failure).toEqual({
      title: "Review could not start",
      message: "Base origin/mian doesn't resolve.",
      base: true,
    })
    expect(sidebarMode({ snapshot: base, loading: false, failure, launcherOpen: true, showPrevious: false })).toBe(
      "failed",
    )
    const failed = { ...base, reviewRequests: [{ id: "f", status: "failed", createdAt: 1, message: "No" }] }
    expect(failureOf(failed as CheckoutSnapshot, { dismissed: new Set() })?.message).toBe("No")
    expect(failureOf(failed as CheckoutSnapshot, { dismissed: new Set(["f"]) })).toBeUndefined()
  })

  test("short host viewports can scroll past the bounded list to neighboring sections", async () => {
    const many = Array.from({ length: 30 }, (_, i) => finding({ id: `CB-${i}`, title: `Finding ${i}` }))
    const c = fakeSidebar({ findings: many })
    const { view, settle, frame } = await mount(
      () => (
        <scrollbox id="host-sidebar" height={12} scrollY scrollX={false} horizontalScrollbarOptions={{ height: 0 }}>
          <text>Neighbor before</text>
          <Sidebar controller={c} embedded />
          <text id="neighbor-after">Neighbor after</text>
        </scrollbox>
      ),
      { width: 40, height: 14 },
    )
    try {
      await settle()
      expect(view.renderer.root.findDescendantById("cb-list")!.height).toBe(20)
      const outer = view.renderer.root.findDescendantById("host-sidebar") as ScrollBoxRenderable
      outer.scrollChildIntoView("neighbor-after")
      await settle(1)
      expect(frame()).toContain("Neighbor after")
    } finally {
      view.renderer.destroy()
    }
  })
})
