/** @jsxImportSource @opentui/solid */
// Wireframe S1–S6 rendered at 40 columns in the prototype dark palette. Set CB_FRAMES_DIR
// to also write each frame as text, for comparing with the wireframe by eye.
import { expect, test } from "bun:test"
import { Sidebar } from "../src/ui/sidebar/Sidebar"
import { fakeSidebar, mount, saveFrame } from "./ui-fixtures-v2"

const WIDTH = 40
const save = saveFrame

test("S1 persistent summary: latest publication preview, global counts and top navigation", async () => {
  const controller = { ...fakeSidebar(), chooseCapturedDiff() {}, exportReview() {} }
  const { view, settle, frame } = await mount(() => <Sidebar controller={controller} />, { width: WIDTH, height: 24 })
  try {
    await settle()
    const text = frame()
    save("S1-summary", text)
    expect(text).toMatch(/▼ (•ᴥ• )?Code Beaver/)
    // The review card starts directly beneath the action row, with no separator row.
    expect(text.split("\n")[4]).toContain("╭")
    // The status badge: open counts by severity, in the header.
    expect(text.split("\n")[0]).toMatch(/Code Beaver\s+█+.*•••/)
    expect(text).toContain("•••")
    expect(text).toContain("Latest Review")
    expect(text).not.toContain("in chat ↑")
    expect(view.renderer.root.findDescendantById("cb-latest-review-graph")).toBeDefined()
    expect(text.split("\n")[0]).toContain("2● 1▲ 1◆")
    expect(view.renderer.root.findDescendantById("cb-summary")).toBeUndefined()
    expect(view.renderer.root.findDescendantById("cb-findings-recap")).toBeUndefined()
    expect(text).not.toContain("Group:")
    expect(text).not.toContain("Keep snapshot evidence immutable")
    expect(text).toContain("↻ New review")
    expect(text).toContain("⌘ Code")
    expect(view.renderer.root.findDescendantById("cb-review-export-review-1")).toBeDefined()
  } finally {
    view.renderer.destroy()
  }
})

test("S2 quick dispatch with two selected", async () => {
  const controller = fakeSidebar()
  controller.set.selected(["CB-0005", "CB-0008"])
  const { view, settle, frame } = await mount(() => <Sidebar controller={controller} embedded />, {
    width: WIDTH,
    height: 30,
  })
  try {
    await settle()
    const text = frame()
    save("S2-quick-dispatch", text)
    expect(text).toContain("[●] Keep snapshot evidence immutable")
    expect(text).toContain("[●] Retry loop never backs off")
    expect(text).toContain("2 selected · 1 steered")
    expect(text).toContain("Clear")
    expect(text).toContain("▐ Plan ▌ Build")
    expect(text).toContain("Review selection")
    expect(text).toContain("Dispatch")
    expect(text).not.toContain("New review ▸")
  } finally {
    view.renderer.destroy()
  }
})

test("S3 group by File with a SEVERAL FILES group", async () => {
  const controller = fakeSidebar()
  controller.setGroupBy("file")
  const { view, settle, frame } = await mount(() => <Sidebar controller={controller} embedded />, {
    width: WIDTH,
    height: 24,
  })
  try {
    await settle()
    const text = frame()
    save("S3-group-by-file", text)
    expect(text).toContain("Group: File ▼")
    expect(text).toMatch(/^…\/.*storage\/checkout-store\.ts\s+2$/m)
    expect(text).toMatch(/SEVERAL FILES\s+1/)
    expect(text).toMatch(/\[◇\] Make focus visible on actions\s+\+2/)
  } finally {
    view.renderer.destroy()
  }
})

test("S4 launcher", async () => {
  const controller = fakeSidebar({ mode: "launcher", review: undefined, findings: [] })
  const { view, settle, frame } = await mount(() => <Sidebar controller={controller} />, { width: WIDTH, height: 30 })
  try {
    await settle()
    const text = frame()
    save("S4-launcher", text)
    expect(text).toContain("All changes ▼")
    expect(text).toContain("↳ origin/main")
    expect(text).toContain("Review changes")
    expect(text).not.toContain("REVIEWER")
    expect(text).not.toContain("FOCUS (OPTIONAL)")
    expect(text).toContain("Focus (optional), e.g. error paths")
    // One row directly under the button, marked by an inline icon.
    expect(text).toMatch(/╰─+╯ ╰─+╯\n✎ +Focus \(optional\)/)
    expect(text).not.toContain("12 files")
    expect(text).not.toContain("Files ▸")
    expect(text).not.toContain("Ready when you are")
    expect(text).not.toContain("Back to review")
  } finally {
    view.renderer.destroy()
  }
})

test("S5 running", async () => {
  const controller = fakeSidebar({ mode: "running" })
  const { view, settle, frame } = await mount(() => <Sidebar controller={controller} />, { width: WIDTH, height: 20 })
  try {
    await settle()
    const text = frame()
    save("S5-running", text)
    expect(text).toMatch(/Reviewing · 0:4\d/)
    expect(text).toContain("Sherlock is reviewing in the chat")
    expect(text).toContain("All changes · origin/main · 12 files")
    expect(text).not.toContain("Show in chat ↑")
    expect(text).toContain("Stop review")
    expect(text).toContain("Previous review · 14:02 (4 open)")
  } finally {
    view.renderer.destroy()
  }
})

test("S6 failed", async () => {
  const controller = fakeSidebar({ mode: "failed", findings: [], review: undefined })
  controller.set.failure({ title: "Review could not start", message: "Base origin/mian doesn't resolve.", base: true })
  const { view, settle, frame } = await mount(() => <Sidebar controller={controller} />, { width: WIDTH, height: 12 })
  try {
    await settle()
    const text = frame()
    save("S6-failed", text)
    expect(text).toContain("! Review could not start")
    expect(text).toContain("Base origin/mian doesn't resolve.")
    expect(text).toContain("Choose base…")
    expect(text).toContain("Retry")
  } finally {
    view.renderer.destroy()
  }
})
