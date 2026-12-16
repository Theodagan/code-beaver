/** @jsxImportSource @opentui/solid */
import { describe, expect, test } from "bun:test"
import { ScrollBoxRenderable, type TextareaRenderable } from "@opentui/core"
import { createSignal } from "solid-js"
import { ReviewPanel } from "../src/ui/panel/ReviewPanel"
import { fileUrl, filetypeOf } from "../src/ui/panel/FindingDetail"
import { reportSections } from "../src/ui/panel/ReportView"
import { fakePanel, fakeSidebar, finding, mount, s1Findings, s1Review, saveFrame } from "./ui-fixtures-v2"
import { lightTheme, theme } from "./native-theme"
import type { PanelController } from "../src/ui/panel/types"

const SIZE = { width: 84, height: 48 }

test("summary metadata activates the finding while the compact checkbox only selects", async () => {
  const c = fakePanel({ view: "report" })
  const { view, settle, click } = await mount(() => <ReviewPanel controller={c} />, SIZE)
  try {
    await settle(3)
    const selector = view.renderer.root.findDescendantById("cb-report-select-CB-0005")!
    const row = view.renderer.root.findDescendantById("cb-report-row-CB-0005")!
    expect(selector.width).toBe(5)
    expect(selector.height).toBe(3)
    expect(Math.abs(selector.y + selector.height / 2 - (row.y + row.height / 2))).toBeLessThanOrEqual(0.5)
    await view.mockMouse.click(selector.x + 2, selector.y + 2)
    await settle()
    expect(c.view()).toBe("report")
    expect(c.selected().has("CB-0005")).toBe(true)
    await click("cb-report-location-CB-0005")
    expect(c.view()).toBe("finding")
    expect(c.finding()?.id).toBe("CB-0005")
  } finally {
    view.renderer.destroy()
  }
})

test("detail selection toggles without leaving the finding", async () => {
  const c = fakePanel()
  const { view, settle, click } = await mount(() => <ReviewPanel controller={c} />, SIZE)
  try {
    await settle()
    await click("cb-detail-select")
    expect(c.selected().has("CB-0005")).toBe(true)
    expect(c.view()).toBe("finding")
    await click("cb-detail-select")
    expect(c.selected().has("CB-0005")).toBe(false)
  } finally {
    view.renderer.destroy()
  }
})

test("finding detail exposes consequence risks, lazy history and resolution attribution without mandatory notes", async () => {
  const c = fakePanel({
    findings: [
      finding({
        id: "CB-0005",
        state: "fixed",
        risks: ["Compromised tokens survive rotation"],
        resolution: { kind: "reported", actor: "Build", at: 100 },
        assessment: {
          outcome: "unknown",
          actor: "Sherlock",
          at: 101,
          explanation: "Runtime configuration unavailable",
        },
      }),
    ],
  })
  let loads = 0
  const controller: PanelController = {
    ...c,
    loadHistory: () => {
      loads++
    },
    history: () => ({
      note: "Relevant edit; not proven defect introduction",
      commits: [{ hash: "a".repeat(40), author: "Alex", date: "2026-10-01", message: "Allow refresh" }],
    }),
  }
  const { view, settle, frame } = await mount(() => <ReviewPanel controller={controller} />, { width: 100, height: 65 })
  try {
    await settle(4)
    expect(loads).toBe(1)
    expect(frame()).toContain("RISKS IF LEFT UNFIXED")
    expect(frame()).toContain("Compromised tokens survive rotation")
    expect(frame()).toContain("Reported resolved · Build")
    expect(frame()).toContain("not proven defect introduction")
    expect(frame()).toContain("Alex")
  } finally {
    view.renderer.destroy()
  }
})

describe("§5 finding detail", () => {
  test("arrow shortcuts navigate findings without stealing editor or workspace control keys", async () => {
    const c = fakePanel()
    let focused: any = null
    let layer: any
    const renderer = {
      width: SIZE.width,
      height: SIZE.height,
      on() {},
      off() {},
      get currentFocusedRenderable() {
        return focused
      },
    }
    const panel = { focused: true }
    const { view, settle } = await mount(() => <ReviewPanel controller={c} panel={panel} />, SIZE, {
      renderer: renderer as any,
      keymap: {
        layer: (factory: () => unknown) => {
          layer = factory()
        },
      } as any,
    })
    try {
      await settle()
      const right = layer.commands.find((command: any) => command.bind === "right")
      const left = layer.commands.find((command: any) => command.bind === "left")
      expect(layer.enabled()).toBe(true)
      const first = c.finding()!.id
      left.run()
      expect(c.finding()!.id).toBe(first)
      right.run()
      expect(c.finding()!.id).not.toBe(first)
      left.run()
      expect(c.finding()!.id).toBe(first)
      for (let i = 0; i < 10; i++) right.run()
      const last = c.finding()!.id
      expect(c.view()).toBe("dispatch")
      await settle()
      expect(view.captureCharFrame()).toContain("5 / 5")
      right.run()
      expect(c.finding()!.id).toBe(last)
      focused = { plainText: "editing" }
      expect(layer.enabled()).toBe(false)
      focused = { id: "cb-workspace-pane", parent: null }
      expect(left.run()).toBe(false)
      expect(c.finding()!.id).toBe(last)
      focused = view.renderer.root.findDescendantById("cb-next")
      left.run()
      expect(c.view()).toBe("finding")
      expect(c.finding()!.id).toBe(last)
      focused = null
      left.run()
      expect(c.finding()!.id).not.toBe(last)
      focused = null
      panel.focused = false
      expect(layer.enabled()).toBe(false)
      panel.focused = true
      c.setView("report")
      expect(layer.enabled()).toBe(false)
    } finally {
      view.renderer.destroy()
    }
  })

  for (const palette of [theme, lightTheme])
    test(`header, evidence and the fix choice in reading order (${palette === theme ? "dark" : "light"})`, async () => {
      const c = fakePanel()
      const { view, waitFor } = await mount(() => <ReviewPanel controller={c} />, SIZE, { theme: palette })
      try {
        await waitFor("AGENTS.md › Preserve evidence provenance")
        const text = await waitFor("Build each retained snapshot")
        if (palette === theme) saveFrame("P5-finding-detail", text)
        expect(text).toContain("● HIGH · CB-0005")
        expect(text).toContain("⬅ 1 / 5 ⮕")
        expect(text).not.toContain("← Prev")
        expect(text).not.toContain("Next →")
        expect(text).not.toContain("Chat ↑")
        expect(text).toContain("Keep snapshot evidence immutable")
        // A long path is middle-truncated with an ellipsis, never clipped.
        expect(text).toContain("/work/checkout/src")
        expect(text).toContain("checkout-store.ts:244–268")
        expect(text).toContain("…")
        const order = ["CONTEXT", "snapshot.findings = state.findings", "PROBLEM", "VIOLATION", "FIX", "Recommended"]
        const at = order.map((label) => text.indexOf(label))
        expect(at.every((index) => index >= 0)).toBe(true)
        expect([...at].sort((a, b) => a - b)).toEqual(at)
        expect(text).toContain("AGENTS.md › Preserve evidence provenance")
        expect(text).toContain("( ) Recommended")
        expect(text).toContain("(●) My steering")
        expect(text).toContain("keep publication ids; don't touch the reader path")
        // Dispatch toggles selection; the batch submission belongs to the dispatch view.
        expect(view.renderer.root.findDescendantById("cb-detail-select")).toBeDefined()
        expect(view.renderer.root.findDescendantById("cb-document")).toBeDefined()
        expect(view.renderer.root.findDescendantById("cb-ignore")).toBeDefined()
        expect(text).toContain("↗ Explain")
        // No patch on this finding: no patch preview.
        expect(text).not.toContain("PATCH PREVIEW")
      } finally {
        view.renderer.destroy()
      }
    })

  test("typing steering selects My steering and keeps the editor across refreshes", async () => {
    const c = fakePanel()
    const { view, settle, click, clickAt, frame } = await mount(() => <ReviewPanel controller={c} />, SIZE)
    try {
      await settle(4)
      await click("cb-next")
      expect(frame()).toContain("● HIGH · CB-0008")
      expect(frame()).toContain("(●) Recommended")
      const editor = view.renderer.root.findDescendantById("cb-steer-CB-0008") as TextareaRenderable
      editor.focus()
      await view.mockInput.typeText("Cap at 10 s")
      await settle(2)
      expect(c.calls.filter((call) => call.name === "editSteering").at(-1)!.args).toEqual(["CB-0008", "Cap at 10 s"])
      expect(c.fixChoice("CB-0008")).toBe("steering")
      expect(frame()).toContain("(●) My steering")
      expect(frame()).toContain("( ) Recommended")
      editor.cursorOffset = 7
      await view.mockInput.typeText("most ")
      await settle()
      expect(editor.plainText).toBe("Cap at most 10 s")
      expect(editor.cursorOffset).toBe(12)
      // A server refresh of the same finding keeps the same editor, its text and focus.
      c.setFindings(c.ordered().map((item) => (item.id === "CB-0008" ? { ...item, version: 2 } : item)))
      await settle(1)
      expect(view.renderer.root.findDescendantById("cb-steer-CB-0008")).toBe(editor)
      expect(editor.plainText).toBe("Cap at most 10 s")
      expect(editor.cursorOffset).toBe(12)
      expect(editor.focused).toBe(true)
      await clickAt("cb-fix-choice", 0)
      expect(c.calls.at(-1)).toEqual({ name: "chooseFix", args: ["CB-0008", "recommended"] })
      expect(frame()).toContain("(●) Recommended")
    } finally {
      view.renderer.destroy()
    }
  })

  test("Prev/Next follow the sidebar order; the bottom row reaches every action", async () => {
    const c = fakePanel()
    const { view, settle, click, clickAt, frame } = await mount(() => <ReviewPanel controller={c} />, SIZE)
    try {
      await settle(4)
      await click("cb-prev")
      expect(frame()).toContain("1 / 5")
      await click("cb-next")
      await click("cb-next")
      expect(frame()).toContain("▲ MEDIUM · CB-0006")
      await click("cb-document")
      await click("cb-ignore")
      await click("cb-explain")
      await click("cb-panel-close")
      expect(c.calls.map((call) => [call.name, ...call.args])).toEqual([
        ["document", "CB-0006"],
        ["ignore", "CB-0006"],
        ["explain", "CB-0006"],
        ["close"],
      ])
    } finally {
      view.renderer.destroy()
    }
  })

  test("an open finding offers Mark resolved as the agent-independent fallback", async () => {
    const c = fakePanel()
    const { view, settle, click } = await mount(() => <ReviewPanel controller={c} />, SIZE)
    try {
      await settle(4)
      const resolve = view.renderer.root.findDescendantById("cb-resolve")
      expect(resolve).toBeDefined()
      await click("cb-resolve")
      expect(c.calls.map((call) => [call.name, ...call.args])).toContainEqual(["markResolved", expect.any(String)])
    } finally {
      view.renderer.destroy()
    }
  })

  test("a patch shows a preview with Apply; an ignored finding offers Restore", async () => {
    const diff = "diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-before\n+after\n"
    const c = fakePanel({
      findings: [
        finding({ id: "CB-0001", title: "Patched", patch: { diff, sourceReviewId: "r", createdAt: 1 } }),
        finding({ id: "CB-0002", title: "Hidden", state: "ignored" }),
      ],
    })
    const { view, settle, click, clickAt, frame } = await mount(() => <ReviewPanel controller={c} />, SIZE)
    try {
      await settle(4)
      expect(frame()).toContain("PATCH PREVIEW")
      const workflow = view.renderer.root.findDescendantById("cb-finding-toolbar-row")!
      expect(workflow.getChildren().map((child) => child.id)).toContain("cb-apply-patch")
      const scroll = view.renderer.root.findDescendantById("cb-detail-scroll") as ScrollBoxRenderable
      scroll.scrollChildIntoView("cb-patch")
      await settle(2)
      expect(frame()).toContain("+after")
      scroll.scrollChildIntoView("cb-apply-patch")
      await settle(1)
      await click("cb-apply-patch")
      expect(c.calls.at(-1)).toEqual({ name: "applyPatch", args: ["CB-0001"] })
      c.select("CB-0002")
      await settle(2)
      expect(frame()).toContain("Restore")
      const restoreActions = view.renderer.root
        .findDescendantById("cb-finding-toolbar-row")!
        .getChildren()
        .map((child) => child.id)
      expect(restoreActions).toContain("cb-restore")
      expect(restoreActions).not.toContain("cb-ignore")
      expect(view.renderer.root.findDescendantById("cb-steer-CB-0002")).toBeUndefined()
      await click("cb-restore")
      expect(c.calls.at(-1)).toEqual({ name: "restore", args: ["CB-0002"] })
    } finally {
      view.renderer.destroy()
    }
  })

  test("draft recovery stays visible with resolve and discard", async () => {
    const base = fakePanel()
    const [draft, setDraft] = createSignal<ReturnType<PanelController["draft"]>>({
      status: "conflict",
      message: "Server instructions changed",
    })
    const c: PanelController = {
      ...base,
      draft,
    }
    const { view, settle, click, clickAt, frame } = await mount(() => <ReviewPanel controller={c} />, SIZE)
    try {
      await settle(4)
      expect(frame()).toContain("Draft conflict · Server instructions changed")
      await click("cb-resolve-draft")
      await click("cb-discard-draft")
      expect(base.calls.map((call) => call.name)).toEqual(["resolveDraft", "discardDraft"])
      setDraft({ status: "saving" })
      await settle()
      expect(frame()).toContain("Draft saving")
      setDraft(undefined)
      await settle()
      expect(view.renderer.root.findDescendantById("cb-draft")).toBeUndefined()
    } finally {
      view.renderer.destroy()
    }
  })

  test("file links and code filetypes", () => {
    expect(fileUrl("/work/checkout", "src/a b.ts")).toBe("file:///work/checkout/src/a%20b.ts")
    expect(fileUrl("/work/checkout", "src/a#?.ts", "2–4")).toBe("file:///work/checkout/src/a%23%3F.ts#L2-L4")
    expect(fileUrl("/work/checkout", "a.ts, b.ts")).toBe("file:///work/checkout/a.ts")
    expect(filetypeOf("src/x.tsx")).toBe("tsx")
    expect(filetypeOf("README")).toBeUndefined()
  })
})

describe("§6 dispatch sheet", () => {
  test("lists each finding's fix, chooses the target and sends", async () => {
    const c = fakePanel({ view: "dispatch", selected: ["CB-0005", "CB-0008"] })
    const { view, settle, click, clickAt, frame, waitFor } = await mount(() => <ReviewPanel controller={c} />, SIZE)
    try {
      await settle(2)
      const text = await waitFor("Add exponential backoff with a 30 s cap")
      saveFrame("P6-dispatch-sheet", text)
      expect(text).toContain("DISPATCH 2 FINDINGS")
      expect(text).toMatch(/● CB-0005 {2}Keep snapshot evidence immutable\s+✎ My steering ▸/)
      expect(text).toContain("keep publication ids; don't touch the reader path")
      expect(text).toMatch(/● CB-0008 {2}Retry loop never backs off\s+Recommended ▸/)
      expect(text).toContain("Add exponential backoff with a 30 s cap")
      expect(text).toContain("SEND TO")
      expect(text).toContain("(●) Plan")
      expect(text).toContain("( ) Build")
      expect(text).toContain("Fix plan → agreed in chat")
      expect(text).toContain("/triage-findings")
      expect(text).toContain("One child sessio")
      expect(text).toContain("/triage-fix-dispatch")
      expect(text).toContain("Unselected findings stay open in the inbox.")
      expect(text).toContain("Send to Plan")
      await click("cb-sheet-target-task")
      expect(frame()).toContain("(●) Build")
      expect(frame()).toContain("Send to Build")
      await click("cb-sheet-send")
      await click("cb-sheet-CB-0008")
      expect(c.calls.map((call) => [call.name, ...call.args])).toEqual([
        ["setTarget", "task"],
        ["send"],
        ["openFinding", "CB-0008"],
      ])
      expect(frame()).toContain("2 / 5")
    } finally {
      view.renderer.destroy()
    }
  })
})

describe("report view", () => {
  test("Summary, Steering compliance, Changes overview and Testing advice when stored", async () => {
    const review = s1Review({
      summary: { counts: { High: 2, Medium: 1, Low: 1 }, findingIds: [], statement: "Two **risky** paths." },
      steering: { detected: true, status: "Warn", note: "AGENTS.md partly followed" },
      changes: [{ file: "src/a.ts", purpose: "Adds retries" }],
      testingAdvice: ["Run the retry suite"],
    })
    expect(reportSections(review).map((section) => section.title)).toEqual([
      "Summary",
      "Steering compliance",
      "Changes overview",
      "Testing advice",
    ])
    expect(reportSections(s1Review({ steering: undefined })).map((section) => section.title)).toEqual([])
    const base = fakePanel({ view: "report" })
    const c: PanelController = { ...base, review: () => review }
    const { view, waitFor } = await mount(() => <ReviewPanel controller={c} />, SIZE)
    try {
      await waitFor("Two risky paths.")
      await waitFor("AGENTS.md partly followed")
      await waitFor("Adds retries")
      const text = await waitFor("Run the retry suite")
      saveFrame("P-report-view", text)
      expect(text).toContain("REPORT · 14:02 · Sherlock")
      for (const label of ["SUMMARY", "STEERING COMPLIANCE", "CHANGES OVERVIEW", "TESTING ADVICE"])
        expect(text).toContain(label)
      expect(text).toContain("Two risky paths.")
      expect(text).toContain("AGENTS.md partly followed")
      expect(text).toContain("Adds retries")
      expect(text).toContain("Run the retry suite")
    } finally {
      view.renderer.destroy()
    }
  })
})

test("a long report stays short: a bold lead, clamped prose, a change tree and Show all", async () => {
  const long =
    "The branch was meant to make Spex first-class in OpenCode, but the redesign introduces functional failures. " +
    "Seven findings, one High and six Medium. Against origin/dev the only committed change is the Docker demo; " +
    "the actual UI rewrite is uncommitted across 35 paths including four new primitives and two deleted modules. " +
    "The central implementation failure is capability-losing screen consolidation plus disconnected pane state."
  const review = s1Review({
    summary: { counts: { High: 1, Medium: 6, Low: 0 }, findingIds: [], statement: long },
    steering: { detected: true, status: "Fail", note: "The original direction is better keyboard access. ".repeat(6) },
    changes: Array.from({ length: 8 }, (_, i) => ({
      file: `src/surfaces/group-${i}/a.ts; src/surfaces/group-${i}/b.ts`,
      purpose: `Purpose of change ${i}.`,
    })),
    testingAdvice: ["Run the retry suite", "Check the console Board on the real host"],
  })
  const base = fakePanel({ view: "report" })
  const c: PanelController = { ...base, review: () => review }
  const { view, waitFor, click, frame } = await mount(() => <ReviewPanel controller={c} />, { width: 84, height: 80 })
  try {
    const text = await waitFor("Run the retry suite")
    saveFrame("P-report-long", text)
    expect(text).toMatch(/Steering ✕ Fail/)
    expect(text).toContain("1 High · 6 Med · 0 Low")
    expect(text).toMatch(/SUMMARY ─+/)
    expect(text).toMatch(/STEERING COMPLIANCE ─+ ✕ Fail/)
    expect(text).toMatch(/CHANGES OVERVIEW ─+ 8 changes · 16 files/)
    expect(text).toContain("The branch was meant to make Spex first-class in OpenCode")
    // The rest of the summary stops after three lines.
    expect(text).not.toContain("disconnected pane state")
    expect(text).toContain("├─ group-0/")
    expect(text).toMatch(/… \d+ more files/)
    expect(text).not.toContain("Purpose of change 7.")
    await click("cb-report-summary-rest-more")
    expect(await waitFor("disconnected pane state")).toContain("Show less ▴")
    await click("cb-report-changes-more")
    let scroll = view.renderer.root.findDescendantById("cb-report-changes-more")!.parent
    while (scroll && !(scroll instanceof ScrollBoxRenderable)) scroll = scroll.parent
    ;(scroll as ScrollBoxRenderable).scrollChildIntoView("cb-report-changes-more")
    await waitFor("Purpose of change 7.")
    expect(view.renderer.root.findDescendantById("cb-report-findings")).toBeUndefined()
    c.openFinding("CB-0005")
    await waitFor("1 / 5")
    expect(c.view()).toBe("finding")
    expect(frame()).toContain("1 / 5")
  } finally {
    view.renderer.destroy()
  }
})

test("an empty panel shows the empty state", async () => {
  const c = fakePanel({ findings: [] })
  const { view, settle, frame } = await mount(() => <ReviewPanel controller={c} />, SIZE)
  try {
    await settle(1)
    expect(frame()).toContain("Your next finding opens here")
    expect(s1Findings()).toHaveLength(4)
  } finally {
    view.renderer.destroy()
  }
})

describe("workspace: the full-size panel mirrors the sidebar", () => {
  test("sidebar list on the left, the open finding on the right, with the workspace bar", async () => {
    const c = fakePanel()
    const sidebar = fakeSidebar()
    let toggled = 0
    const { view, waitFor, click } = await mount(
      () => (
        <ReviewPanel
          controller={c}
          sidebar={sidebar}
          panel={{ presentation: "fullscreen", width: 160, focused: true, toggleFullscreen: () => void toggled++ }}
        />
      ),
      { width: 160, height: 48 },
    )
    try {
      const text = await waitFor("Build each retained snapshot")
      saveFrame("W-workspace", text)
      expect(text).toContain("CODE BEAVER · ")
      expect(text).toContain("Summary")
      // The bar across the top carries ⇲ Reduce and ✕ flush with the right edge.
      const bar = text.split("\n")[1]
      expect(bar).toMatch(/⇲ Reduce.*✕ Close/)
      expect(bar.length).toBe(160)
      // The left pane is the sidebar: summary card, group toolbar, rows and the footer triggers.
      expect(text).toContain("Group: Severity ▼")
      expect(text).toContain("Keep snapshot evidence immutable")
      expect(text).not.toContain("Workspace ↗")
      // The right pane is the finding detail.
      expect(text).toContain("1 / 5")
      expect(text).toContain("→/j next · ←/k previous")
      // Wide terminals get the two-line rows: id, file and lines under each title.
      expect(text).toMatch(/CB-0005 · .*checkout-store\.ts:244–268/)
      await click("cb-panel-toggle")
      expect(toggled).toBe(1)
      await click("cb-workspace-summary")
      expect(sidebar.calls.map((call) => call.name)).toContain("openReport")
    } finally {
      view.renderer.destroy()
    }
  })

  test("without the fullscreen presentation the panel stays a single pane", async () => {
    const c = fakePanel()
    const { view, waitFor } = await mount(
      () => (
        <ReviewPanel
          controller={c}
          sidebar={fakeSidebar()}
          panel={{ presentation: "panel", width: 84, toggleFullscreen: () => {} }}
        />
      ),
      SIZE,
    )
    try {
      const text = await waitFor("Build each retained snapshot")
      expect(text).not.toContain("Group: Severity ▼")
      expect(text).toContain("Expand")
    } finally {
      view.renderer.destroy()
    }
  })

  test("a mid-size terminal splits with one-line rows; a narrow one shows one pane at a time", async () => {
    const make = (width: number) =>
      mount(
        () => (
          <ReviewPanel
            controller={fakePanel()}
            sidebar={fakeSidebar()}
            panel={{ presentation: "fullscreen", width, focused: true, toggleFullscreen: () => {} }}
          />
        ),
        { width, height: 40 },
      )
    const mid = await make(104)
    try {
      const text = await mid.waitFor("Build each retained snapshot")
      expect(text).toContain("Group: Severity ▼")
      expect(text).not.toMatch(/CB-0005 · .*checkout-store/)
    } finally {
      mid.view.renderer.destroy()
    }
    const narrow = await make(80)
    try {
      // A finding is open, so the detail pane is forward and the list is one tap away.
      const text = await narrow.waitFor("Build each retained snapshot")
      expect(text).toContain("Findings")
      expect(text).toContain("Detail")
      expect(text).not.toContain("Group: Severity ▼")
      await narrow.click("cb-workspace-pane-list")
      expect(narrow.frame()).toContain("Group: Severity ▼")
      expect(narrow.frame()).not.toContain("1 / 4")
    } finally {
      narrow.view.renderer.destroy()
    }
  })

  test("typing j or space in the launcher's focus input does not step or select findings", async () => {
    const c = fakePanel()
    const sidebar = fakeSidebar({ mode: "launcher" })
    const { view, settle, click } = await mount(
      () => (
        <ReviewPanel
          controller={c}
          sidebar={sidebar}
          panel={{ presentation: "fullscreen", width: 160, focused: true, toggleFullscreen: () => {} }}
        />
      ),
      { width: 160, height: 48 },
    )
    try {
      await settle()
      await click("cb-focus")
      await view.mockInput.typeText("jk the rpc paths")
      await settle(1)
      expect(c.calls.filter((call) => ["next", "prev", "toggle"].includes(call.name))).toEqual([])
      expect(sidebar.launcher.focus()).toBe("jk the rpc paths")
    } finally {
      view.renderer.destroy()
    }
  })

  test("every view in the side panel has ⇱ Expand next to ✕; the workspace bar owns them when expanded", async () => {
    let toggled = 0
    for (const view of ["finding", "report", "dispatch"] as const) {
      const c = fakePanel({ view })
      const {
        view: rendered,
        settle,
        click,
        frame,
      } = await mount(
        () => (
          <ReviewPanel
            controller={c}
            sidebar={fakeSidebar()}
            panel={{ presentation: "panel", width: 84, toggleFullscreen: () => void toggled++ }}
          />
        ),
        SIZE,
      )
      try {
        await settle()
        // One shell header for every view: ⇱ Expand next to ✕, and no view draws a second pair.
        expect(frame().split("\n")[1]).toMatch(/⇱ Expand.*✕ Close/)
        expect(frame().split("✕").length - 1).toBe(1)
        await click("cb-panel-toggle")
      } finally {
        rendered.renderer.destroy()
      }
    }
    expect(toggled).toBe(3)
  })

  for (const presentation of ["panel", "fullscreen"] as const)
    for (const width of [45, 84, 160])
      test(`${presentation} header aligns controls to the right at ${width} columns`, async () => {
        let toggles = 0
        const { view, settle, frame } = await mount(
          () => (
            <ReviewPanel
              controller={fakePanel()}
              sidebar={fakeSidebar()}
              panel={{ presentation, width, toggleFullscreen: () => toggles++ }}
            />
          ),
          { width, height: 36 },
        )
        try {
          await settle(3)
          const node = (id: string) => view.renderer.root.findDescendantById(id)!
          const summary = node("cb-workspace-summary")
          const toggle = node("cb-panel-toggle")
          const close = node("cb-panel-close")
          const title = node("cb-panel-title")
          if (presentation === "panel") {
            expect(summary.x).toBeGreaterThan(title.x)
            expect(summary.y).toBe(toggle.y)
          } else if (width >= 96) {
            expect(summary.parent?.parent?.id).toBe("cb-summary")
          }
          expect(toggle.y).toBe(close.y)
          expect(title.x + title.width).toBeLessThan(toggle.x)
          expect(title.width).toBeGreaterThanOrEqual(11)
          expect(close.x + close.width).toBe(width)
          expect(frame().split("\n")[1]).toContain(width === 45 ? "CODE" : "CODE BEAVER")
          toggle.focus()
          view.mockInput.pressKey("RETURN")
          expect(toggles).toBe(1)
        } finally {
          view.renderer.destroy()
        }
      })

  test("− / + resize the list; the workspace controls reach the right edge", async () => {
    const { view, settle, click, frame } = await mount(
      () => (
        <ReviewPanel
          controller={fakePanel()}
          sidebar={fakeSidebar()}
          panel={{ presentation: "fullscreen", width: 160, focused: true, toggleFullscreen: () => {} }}
        />
      ),
      { width: 160, height: 48 },
    )
    try {
      await settle()
      // No "List" label on the shell; − / + sit on the sidebar title row, and the title has no collapse toggle.
      expect(frame().split("\n")[1]).not.toContain("List")
      expect(frame()).toContain("Code Beaver")
      expect(view.renderer.root.findDescendantById("cb-workspace-narrower")!.height).toBe(3)
      expect(view.renderer.root.findDescendantById("cb-workspace-wider")!.height).toBe(3)
      // Embedded in the panel the sidebar has no launcher for the panel it is in.
      expect(view.renderer.root.findDescendantById("cb-open-panel")).toBeUndefined()
      expect(view.renderer.root.findDescendantById("cb-sidebar-toggle")).toBeUndefined()
      const close = view.renderer.root.findDescendantById("cb-panel-close")!
      expect(close.x + close.width).toBe(160)
      expect(frame().split("\n")[1]).toMatch(/⇲ Reduce.*✕ Close/)
      // The sidebar header in the left pane is the sidebar's own: no window controls added to it.
      expect(frame().split("\n")[4]).not.toMatch(/Reduce|✕/)
      const width = () => view.renderer.root.findDescendantById("cb-workspace-list")!.width
      const before = width()
      await click("cb-workspace-wider")
      expect(width()).toBe(before + 6)
      await click("cb-workspace-narrower")
      await click("cb-workspace-narrower")
      expect(width()).toBe(before - 6)
    } finally {
      view.renderer.destroy()
    }
  })

  test("without a host toggle, Expand reopens the panel in the other presentation", async () => {
    const opened: unknown[][] = []
    const { view, settle, click } = await mount(
      () => (
        <ReviewPanel controller={fakePanel()} sidebar={fakeSidebar()} panel={{ presentation: "panel", width: 84 }} />
      ),
      SIZE,
      { ui: { panel: { open: (...args: unknown[]) => opened.push(args) } } } as never,
    )
    try {
      await settle()
      await click("cb-panel-toggle")
      expect(opened).toEqual([["code-beaver-v2.review", { presentation: "fullscreen" }]])
    } finally {
      view.renderer.destroy()
    }
  })
})

// Batch work stays in the résumé until the user chooses the existing dispatch sheet.
for (const width of [45, 84, 160]) {
  test(`résumé selection and batch dispatch at ${width} columns`, async () => {
    const c = fakePanel({ view: "report" })
    const { view, settle, click, waitFor, frame } = await mount(
      () => <ReviewPanel controller={c} panel={{ width }} />,
      { width, height: 36 },
    )
    try {
      await settle(3)
      expect(frame()).toContain("0 selected")
      // The top-list control selects and clears; the bottom Dispatch opens the dispatch view.
      await click("cb-report-select-top")
      expect(c.selected().size).toBe(4)
      expect(frame()).toContain("4 selected")
      await click("cb-report-select-top")
      expect(c.selected().size).toBe(0)
      await click("cb-report-select-CB-0006")
      expect([...c.selected()]).toEqual(["CB-0006"])
      expect(c.view()).toBe("report")
      expect(frame()).toContain("1 selected")
      for (const id of [
        "cb-report-batch",
        "cb-report-select-all",
        "cb-report-dispatch",
        "cb-panel-toggle",
        "cb-panel-close",
      ]) {
        const node = view.renderer.root.findDescendantById(id)!
        expect(node.x).toBeGreaterThanOrEqual(0)
        expect(node.x + node.width).toBeLessThanOrEqual(width)
        expect(node.y + node.height).toBeLessThanOrEqual(36)
      }
      saveFrame(`R-batch-${width}`, frame())
      await click("cb-report-dispatch")
      expect(c.view()).toBe("dispatch")
      expect(c.dispatchItems().map((f) => f.id)).toEqual(["CB-0006"])
      await waitFor("Build each retained snapshot")
      await click("cb-sheet-target-task")
      await click("cb-sheet-send")
      expect(c.calls.at(-1)).toEqual({ name: "send", args: [] })
      expect(c.calls.some((call) => call.name === "openFinding")).toBe(false)
    } finally {
      view.renderer.destroy()
    }
  })
}

test("résumé bulk selection skips closed findings and is disabled while busy", async () => {
  const base = fakePanel({
    view: "report",
    findings: [finding({ id: "CB-1" }), finding({ id: "CB-2", state: "ignored" })],
  })
  const { view, settle, click } = await mount(() => <ReviewPanel controller={base} />, SIZE)
  try {
    await settle(2)
    await click("cb-report-select-all")
    expect([...base.selected()]).toEqual(["CB-1"])
  } finally {
    view.renderer.destroy()
  }
  const busy = await mount(() => <ReviewPanel controller={{ ...base, busy: () => true }} />, SIZE)
  try {
    await busy.settle(2)
    await busy.click("cb-report-select-all")
    await busy.click("cb-report-dispatch")
    expect([...base.selected()]).toEqual(["CB-1"])
    expect(base.view()).toBe("report")
  } finally {
    busy.view.renderer.destroy()
  }
})

for (const width of [45, 84, 160]) {
  test(`detail controls stay reachable and ordered at ${width} columns`, async () => {
    const c = {
      ...fakePanel(),
      check: () => {},
      copy: () => {},
      setContext: () => {},
      discuss: () => {},
      loadHistory: () => {},
      fixNow: () => {},
    }
    const { view, settle, click, frame } = await mount(() => <ReviewPanel controller={c} panel={{ width }} />, {
      width,
      height: 28,
    })
    try {
      await settle(3)
      const node = (id: string) => view.renderer.root.findDescendantById(id)!
      // A three-row bottom toolbar remains; Fix Now sits between Ignore and Dispatch.
      expect(node("cb-finding-toolbar").height).toBeGreaterThanOrEqual(3)
      // Header utilities are one-row; the toolbar's workflow buttons stay three rows.
      for (const id of ["cb-prev", "cb-next"]) {
        expect(node(id).x).toBeGreaterThanOrEqual(0)
        expect(node(id).height).toBe(1)
      }
      // One inline row of outlined buttons below the title: Resolve, Check, Copy, Explain.
      const row = ["cb-resolve", "cb-check", "cb-copy", "cb-explain"].map((id) => node(id))
      for (const button of row) {
        expect(button.x).toBeGreaterThanOrEqual(0)
        expect(button.height).toBe(3)
        expect(button.y).toBe(row[0].y)
      }
      expect(row[0].x).toBeLessThan(row[1].x)
      expect(row[1].x).toBeLessThan(row[2].x)
      for (const id of ["cb-detail-select", "cb-document", "cb-ignore", "cb-fix-now"]) {
        expect(node(id).x).toBeGreaterThanOrEqual(0)
        expect(node(id).height).toBe(3)
      }
      expect(node("cb-next").x + node("cb-next").width).toBeLessThanOrEqual(width)
      const order = ["cb-document", "cb-ignore", "cb-fix-now", "cb-detail-select"].map((id) => node(id)?.x)
      // Every ordered control exists whether or not it is the next click target.
      for (const x of order) expect(x).toBeGreaterThanOrEqual(0)
      expect([...order].sort((a, b) => a - b)).toEqual(order)
      // The inline button row sits below the title and filepath.
      expect(node("cb-explain").y).toBeGreaterThan(node("cb-finding-file").y)
      await click("cb-prev")
      expect(c.finding()?.id).toBe("CB-0005")
      await click("cb-next")
      expect(c.finding()?.id).toBe("CB-0008")
      expect(frame()).toContain("CB-0008")
      saveFrame(`F-detail-${width}`, frame())
    } finally {
      view.renderer.destroy()
    }
  })
}

test("section disclosure remembers reading state per finding and preserves the steering editor", async () => {
  const c = fakePanel()
  const { view, settle, click, frame, waitFor } = await mount(() => <ReviewPanel controller={c} />, SIZE)
  try {
    await waitFor("A retained review must keep")
    const before = view.renderer.root.findDescendantById("cb-section-fix-toggle")!.y
    await click("cb-section-problem-toggle")
    expect(frame()).toContain("▶ PROBLEM")
    expect(frame()).not.toContain("A retained review must keep")
    const hidden = view.renderer.root.findDescendantById("cb-section-problem-body")!
    expect(hidden.visible).toBe(false)
    expect(view.renderer.root.findDescendantById("cb-section-fix-toggle")!.y).toBeLessThan(before)
    await click("cb-next")
    expect(frame()).toContain("▼ PROBLEM")
    await click("cb-prev")
    expect(frame()).toContain("▶ PROBLEM")
    const editor = view.renderer.root.findDescendantById("cb-steer-CB-0005") as TextareaRenderable
    editor.focus()
    await view.mockInput.typeText(" Keep this draft")
    await settle(1)
    const text = editor.plainText
    const scroll = view.renderer.root.findDescendantById("cb-detail-scroll") as ScrollBoxRenderable
    scroll.scrollChildIntoView("cb-section-fix-toggle")
    await settle(1)
    await click("cb-section-fix-toggle")
    expect(view.renderer.root.findDescendantById("cb-section-fix-body")!.visible).toBe(false)
    expect(view.renderer.root.findDescendantById("cb-steer-CB-0005")).toBe(editor)
    expect(editor.plainText).toBe(text)
    // Space/Enter operate the disclosure without selecting a finding for dispatch.
    view.renderer.root.findDescendantById("cb-section-fix-toggle")!.focus()
    view.mockInput.pressKey("RETURN")
    await settle(2)
    expect(frame()).toContain("▼ FIX")
    expect(editor.plainText).toBe(text)
    expect(c.selected().size).toBe(0)
  } finally {
    view.renderer.destroy()
  }
})

test("report subsections collapse without losing batch selection", async () => {
  const c = fakePanel({ view: "report" })
  const { view, settle, click, frame } = await mount(() => <ReviewPanel controller={c} />, SIZE)
  try {
    await settle(2)
    await click("cb-report-select-all")
    const inbox = view.renderer.root.findDescendantById("cb-report-inbox")!
    let parent = inbox.parent
    while (parent && !(parent instanceof ScrollBoxRenderable)) parent = parent.parent
    ;(parent as ScrollBoxRenderable).scrollChildIntoView("cb-section-inbox-toggle")
    await settle(1)
    await click("cb-section-inbox-toggle")
    expect(view.renderer.root.findDescendantById("cb-section-inbox-body")!.visible).toBe(false)
    expect(c.selected().size).toBe(4)
    expect(frame()).toContain("4 selected")
    await click("cb-report-dispatch")
    expect(c.view()).toBe("dispatch")
  } finally {
    view.renderer.destroy()
  }
})
