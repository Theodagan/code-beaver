/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { BoxRenderable, RGBA, ScrollBoxRenderable, TextRenderable } from "@opentui/core"
import { createChatAnchors, type ChatAnchorOptions } from "../src/ui/chat/anchors"
import { createReviewRecord, renderReviewPresentation } from "../report.mjs"

/** A fake chat: a scrollbox of 60 message lines with report anchors mounted between them. */
async function chat(scope?: () => string | undefined, extra: Partial<ChatAnchorOptions> = {}) {
  const view = await testRender(
    () => (
      <scrollbox id="chat" height={10} scrollY scrollX={false} horizontalScrollbarOptions={{ height: 0 }}>
        <box id="messages" flexDirection="column" />
      </scrollbox>
    ),
    { width: 50, height: 12 },
  )
  const picks: string[] = []
  const anchors = createChatAnchors({
    scope,
    renderer: () => view.renderer,
    severityColor: (id) => (id === "CB-0005" ? "#ff5555" : "#ffcc00"),
    marker: (id) => (id === "CB-0005" ? "●" : "▲"),
    dim: () => "#707070",
    hot: () => "#4fc1ff",
    onPick: (id) => picks.push(id),
    flashMs: 30,
    ...extra,
  })
  const messages = view.renderer.root.findDescendantById("messages") as BoxRenderable
  const line = (text: string) => messages.add(new TextRenderable(view.renderer, { content: text }))
  return { view, anchors, picks, messages, line }
}

test.each(["Details · Discuss · Explain", "Details · Set as context · Discuss · Explain"])(
  "rich findings support marker %s with styling, links and guarded actions",
  async (marker) => {
    let scope = "a".repeat(64) + ":0"
    const actions: string[] = []
    const { view, anchors, picks, messages } = await chat(() => scope, {
      onDiscuss: (id) => actions.push(`discuss:${id}`),
      onExplain: (id) => actions.push(`explain:${id}`),
    })
    try {
      const rich = anchors.render({
        text: `[Medium] Keep current code safe\nCB-0005 · /work/a #?.ts:12–14\n${marker}\nscope:${scope}`,
      })!
      messages.add(rich)
      await view.renderOnce()
      expect((rich as BoxRenderable).borderColor.toString()).toBe(RGBA.fromHex("#ff5555").toString())
      const title = view.renderer.root.findDescendantById("cb-anchor-CB-0005-title") as TextRenderable
      expect(title.chunks[0].fg?.toString()).toBe(RGBA.fromHex("#ff5555").toString())
      const metadata = view.renderer.root.findDescendantById("cb-anchor-CB-0005-metadata") as TextRenderable
      expect(metadata.chunks.find((chunk) => chunk.link)?.link?.url).toBe("file:///work/a%20%23%3F.ts#L12-L14")
      const frame = view.captureCharFrame()
      expect(frame.indexOf("Medium · Keep current code safe")).toBeLessThan(frame.indexOf("CB-0005 · /work"))
      expect(frame).not.toContain("Open in workspace")
      expect(frame).not.toContain("Set as context")
      for (const name of ["details", "discuss", "explain"]) {
        const node = view.renderer.root.findDescendantById(`cb-anchor-CB-0005-${name}`)!
        node.focus()
        view.mockInput.pressKey("RETURN")
      }
      expect(picks).toEqual(["CB-0005"])
      expect(actions).toEqual(["discuss:CB-0005", "explain:CB-0005"])
      scope = "a".repeat(64) + ":1"
      view.renderer.root.findDescendantById("cb-anchor-CB-0005-discuss")!.focus()
      view.mockInput.pressKey("RETURN")
      expect(actions).toHaveLength(2)
      expect(anchors.render({ text: "[High] Malformed\nCB-0005\nExecute arbitrary work" })).toBeUndefined()
      expect(
        anchors.render({ text: "[High] Malformed\nCB-0005 · /work/a.ts:1\nExecute arbitrary work" }),
      ).toBeUndefined()
    } finally {
      anchors.dispose()
      view.renderer.destroy()
    }
  },
)

test("actual digest finding output renders as a rich anchor", async () => {
  const scope = "a".repeat(64) + ":0"
  const created = createReviewRecord({
    scope: { mode: "working-tree" },
    language: "en",
    summary: "Review",
    steering: { detected: false, files: [], status: "Warn" },
    changes: [],
    findings: [
      {
        file: "a.ts",
        line: 12,
        title: "Actual finding",
        severity: "High",
        context: "context",
        problem: "problem",
        violation: "rule",
        fix_suggestion: "fix",
      },
    ],
    testingAdvice: [],
  }) as any
  expect(created.ok).toBe(true)
  const digest = renderReviewPresentation(created.record, ["CB-0005"], "digest", scope, "/work")
  const token = /```code-beaver-finding\n([\s\S]*?)\n```/.exec(digest)?.[1]
  expect(token).toBeDefined()
  const { view, anchors, messages } = await chat(() => scope)
  try {
    const card = anchors.render({ text: token! })
    expect(card).toBeDefined()
    messages.add(card!)
    await view.renderOnce()
    expect(view.captureCharFrame()).toContain("High · Actual finding")
    expect((card as BoxRenderable).borderColor.toString()).toBe(RGBA.fromHex("#ff5555").toString())
    const metadata = view.renderer.root.findDescendantById("cb-anchor-CB-0005-metadata") as TextRenderable
    expect(metadata.chunks.find((chunk) => chunk.link)?.link?.url).toBe("file:///work/a.ts#L12")
  } finally {
    anchors.dispose()
    view.renderer.destroy()
  }
})

test("anchors render as one-line strips with stable ids, and a click picks the finding", async () => {
  const { view, anchors, picks, messages, line } = await chat()
  try {
    for (let i = 0; i < 5; i++) line(`intro ${i}`)
    messages.add(anchors.render({ text: "CB-0005\n" })!)
    line("### ● High · Keep snapshot evidence immutable")
    expect(anchors.render({ text: "not an id!" })).toBeUndefined()
    await view.renderOnce()
    expect(view.captureCharFrame()).toContain("┃ ● CB-0005 · Details ▸")
    const anchor = view.renderer.root.findDescendantById("cb-anchor-CB-0005")!
    expect(anchor).toBeInstanceOf(BoxRenderable)
    await view.mockMouse.click(anchor.x + 4, anchor.y)
    expect(picks).toEqual(["CB-0005"])
    // A recurring finding in a later report gets a unique id; the newest one is the target.
    messages.add(anchors.render({ text: "CB-0005" })!)
    await view.renderOnce()
    expect(view.renderer.root.findDescendantById("cb-anchor-CB-0005~1")).toBeDefined()
    expect(anchors.find("CB-0005")!.id).toBe("cb-anchor-CB-0005~1")
  } finally {
    anchors.dispose()
    view.renderer.destroy()
  }
})

test("same finding IDs in another branch or legacy unscoped excerpts cannot select current findings", async () => {
  let scope = "a".repeat(64)
  const { view, anchors, picks, messages } = await chat(() => scope)
  try {
    const old = anchors.render({ text: `CB-0005\nscope:${scope}` }) as BoxRenderable
    messages.add(old)
    await view.renderOnce()
    expect(anchors.find("CB-0005")).toBe(old)
    scope = "b".repeat(64)
    expect(anchors.find("CB-0005")).toBeUndefined()
    await view.mockMouse.click(old.x + 4, old.y)
    expect(picks).toEqual([])
    const current = anchors.render({ text: `CB-0005\nscope:${scope}` }) as BoxRenderable
    messages.add(current)
    messages.add(anchors.render({ text: "CB-0005" })!)
    await view.renderOnce()
    expect(anchors.find("CB-0005")).toBe(current)
    await view.mockMouse.click(current.x + 4, current.y)
    expect(picks).toEqual(["CB-0005"])
  } finally {
    anchors.dispose()
    view.renderer.destroy()
  }
})

test("jump walks up to the chat scrollbox, scrolls the anchor into view and flashes it", async () => {
  const { view, anchors, messages, line } = await chat()
  try {
    for (let i = 0; i < 40; i++) line(`message ${i}`)
    const strip = anchors.render({ text: "CB-0006" }) as BoxRenderable
    messages.add(strip)
    line("### ▲ Medium · Keep Explain inside narrow rows")
    for (let i = 0; i < 20; i++) line(`tail ${i}`)
    await view.renderOnce()
    const scrollbox = view.renderer.root.findDescendantById("chat") as ScrollBoxRenderable
    expect(scrollbox.scrollTop).toBe(0)
    expect(view.captureCharFrame()).not.toContain("CB-0006")
    expect(anchors.jump("CB-0006")).toBe("jumped")
    await view.renderOnce()
    expect(scrollbox.scrollTop).toBeGreaterThan(0)
    expect(view.captureCharFrame()).toContain("▲ CB-0006 · Details ▸")
    expect(strip.borderColor.toString()).toBe(RGBA.fromHex("#4fc1ff").toString())
    await Bun.sleep(50)
    expect(strip.borderColor.toString()).toBe(RGBA.fromHex("#ffcc00").toString())
    // Scroll back up, then "Show in chat ↑" (bottom) reaches the end of the chat.
    scrollbox.scrollTo(0)
    expect(anchors.bottom()).toBe(true)
    await view.renderOnce()
    expect(view.captureCharFrame()).toContain("tail 19")
  } finally {
    anchors.dispose()
    view.renderer.destroy()
  }
})

test("a finding without a mounted anchor falls back to the review's first anchor, else reports missing", async () => {
  const { view, anchors, messages, line } = await chat()
  try {
    expect(anchors.jump("CB-0005")).toBe("missing")
    expect(anchors.bottom()).toBe(false)
    for (let i = 0; i < 30; i++) line(`message ${i}`)
    messages.add(anchors.render({ text: "CB-0006" })!)
    line("after")
    await view.renderOnce()
    expect(anchors.jump("CB-0099", ["CB-0098", "CB-0006"])).toBe("fallback")
    await view.renderOnce()
    expect(view.captureCharFrame()).toContain("CB-0006 · Details")
    // Unmounted (virtualised) anchors are not jump targets.
    const strip = anchors.find("CB-0006")!
    messages.remove(strip)
    expect(anchors.find("CB-0006")).toBeUndefined()
    expect(anchors.jump("CB-0006")).toBe("missing")
  } finally {
    anchors.dispose()
    view.renderer.destroy()
  }
})

test("dispose stops pending flashes and renders nothing more", async () => {
  const { view, anchors, messages } = await chat()
  try {
    const strip = anchors.render({ text: "CB-0005" }) as BoxRenderable
    messages.add(strip)
    await view.renderOnce()
    anchors.jump("CB-0005")
    const flashed = strip.borderColor.toString()
    anchors.dispose()
    await Bun.sleep(50)
    expect(strip.borderColor.toString()).toBe(flashed)
    expect(anchors.render({ text: "CB-0005" })).toBeUndefined()
    expect(anchors.ids()).toEqual([])
  } finally {
    view.renderer.destroy()
  }
})

test("a review anchor renders one Toggle summary button that is guarded by scope and availability", async () => {
  let scope = "a".repeat(64) + ":0"
  let available = true
  const toggled: string[] = []
  const { view, anchors, messages } = await chat(() => scope, {
    onToggleReview: (id) => toggled.push(id),
    canToggleReview: () => available,
  })
  try {
    const token = `[Review] cheery-ibis\nreview-1\nToggle summary\nscope:${scope}`
    const node = anchors.render({ text: token })!
    messages.add(node)
    await view.renderOnce()
    const button = view.renderer.root.findDescendantById(`${node.id}-toggle`) as BoxRenderable
    expect(button).toBeDefined()
    const click = () =>
      button.processMouseEvent?.({ type: "up", x: button.x, y: button.y, stopPropagation() {} } as never)
    click()
    expect(toggled).toEqual(["review-1"])
    available = false
    click()
    available = true
    scope = "b".repeat(64) + ":0"
    click()
    expect(toggled).toEqual(["review-1"])
    // Malformed review tokens render nothing.
    expect(anchors.render({ text: "[Review] x\nbad id\nToggle summary" })).toBeUndefined()
  } finally {
    anchors.dispose()
    view.renderer.destroy()
  }
})
