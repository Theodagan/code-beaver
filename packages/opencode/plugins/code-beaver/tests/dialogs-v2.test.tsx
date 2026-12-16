/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import type { JSX } from "@opentui/solid"
import { ScrollBoxRenderable, type TextareaRenderable } from "@opentui/core"
import { createSignal } from "solid-js"
import * as Solid from "solid-js"
import type { GitRef } from "../src/contracts/review"
import { filterRefs, pickBase, plausibleRef } from "../src/ui/dialogs/BasePicker"
import { askIgnore } from "../src/ui/dialogs/ReasonDialog"
import { openSettingsDialog } from "../src/ui/settings/SettingsDialog"
import type { SettingsResponse } from "../src/ui/state/rpc-client"
import { createDispatchPreferences, DISPATCH_STORAGE_KEY } from "../src/ui/state/dispatch-preferences"
import { theme } from "./native-theme"
import { saveFrame } from "./ui-fixtures-v2"

const REFS: GitRef[] = [
  { name: "main", kind: "local", sha: "1".repeat(40) },
  { name: "origin/release/2.4", kind: "remote", sha: "77c0e12".padEnd(40, "0") },
  { name: "origin/main", kind: "remote", sha: "a4c91f2".padEnd(40, "0"), default: true },
  { name: "origin/dev", kind: "remote", sha: "3e9a1b0".padEnd(40, "0") },
  { name: "v1.0.0", kind: "tag", sha: "9".repeat(40) },
]

/** A host whose dialog.show renders into the test view; select answers from a queue. */
async function dialogHost(answers: unknown[] = []) {
  const [body, setBody] = createSignal<(() => JSX.Element) | undefined>()
  let onClose: (() => void) | undefined
  const selects: any[] = []
  const ctx = {
    theme,
    ui: {
      dialog: {
        show: (render: () => JSX.Element, close?: () => void) => {
          onClose = close
          setBody(() => render)
        },
        clear: () => {
          setBody(undefined)
          onClose?.()
        },
        select: async (input: unknown) => {
          selects.push(input)
          return answers.shift()
        },
        prompt: async (_input: unknown) => answers.shift(),
      },
      toast: { show() {} },
    },
  }
  const view = await testRender(
    () => (
      <box flexDirection="column" width="100%">
        <Solid.Show when={body()}>{(render) => render()()}</Solid.Show>
      </box>
    ),
    { width: 64, height: 43 },
  )
  const settle = async (rounds = 2) => {
    for (let i = 0; i < rounds; i++) {
      await Bun.sleep(5)
      await view.renderOnce()
    }
  }
  const click = async (id: string) => {
    await view.renderOnce()
    const node = view.renderer.root.findDescendantById(id)
    if (!node) throw new Error(`No renderable ${id}`)
    let parent = node.parent
    while (parent && !(parent instanceof ScrollBoxRenderable)) parent = parent.parent
    if (parent) {
      parent.scrollChildIntoView(id)
      await settle(1)
    }
    await view.mockMouse.click(node.x, node.y)
    await settle(1)
  }
  return {
    ctx,
    view,
    settle,
    click,
    selects,
    frame: () => view.captureCharFrame(),
    open: () => !!body(),
    escape: () => {
      setBody(undefined)
      onClose?.()
    },
  }
}

test("duration settings validate editable days and preserve values after a failed save", async () => {
  const host = await dialogHost(["0", "45", "7"])
  const saved: unknown[] = []
  let attempts = 0
  const done = openSettingsDialog(host.ctx as never, {
    load: async () => ({
      revision: 1,
      settings: { reviewerId: "Sherlock" },
      agents: [
        { id: "plan", name: "Plan", mode: "primary", edits: false },
        { id: "Sherlock", name: "Sherlock", mode: "primary", edits: false },
        { id: "build", name: "Build", mode: "primary", edits: true },
      ],
      roles: { reviewer: "Sherlock", plan: "plan", task: "build", fixNow: "build" },
    }),
    refs: async () => [],
    defaultTarget: () => "plan",
    fixNowImplementer: () => "build",
    providers: async () => [],
    save: async (draft) => {
      attempts++
      if (attempts === 1) throw new Error("Temporary save failure")
      saved.push(draft)
    },
    maintenance: async () => {},
  })
  try {
    await host.settle()
    await host.click("cb-settings-retention")
    expect(host.frame()).toContain("45 days")
    await host.click("cb-settings-dissolution")
    expect(host.frame()).toContain("7 days")
    await host.click("cb-settings-apply")
    expect(host.open()).toBe(true)
    expect(host.frame()).toContain("45 days")
    await host.click("cb-settings-apply")
    await done
    expect(saved).toEqual([expect.objectContaining({ findingRetentionDays: 45, reviewDissolveDays: 7 })])
  } finally {
    host.view.renderer.destroy()
  }
})

test("§3 base picker: refs as name + kind · sha, the remote default first, filtered as you type", async () => {
  expect(filterRefs(REFS, "").map((ref) => ref.name)[0]).toBe("origin/main")
  expect(filterRefs(REFS, "ori").map((ref) => ref.name)).toEqual(["origin/main", "origin/release/2.4", "origin/dev"])
  expect(filterRefs(REFS, "a4c9").map((ref) => ref.name)).toEqual(["origin/main"])
  expect(plausibleRef("HEAD~2")).toBe(true)
  expect(plausibleRef("a..b")).toBe(false)
  expect(plausibleRef("bad ref")).toBe(false)

  const host = await dialogHost()
  const applied: string[] = []
  try {
    const result = pickBase(host.ctx as never, {
      refs: REFS,
      onApply: (ref) => {
        applied.push(ref)
        return ref === "origin/dev" ? "Base origin/dev doesn't resolve" : undefined
      },
    })
    await host.settle()
    let frame = host.frame()
    saveFrame("D3-base-picker", frame)
    expect(frame).toContain("Compare against")
    expect(frame).toContain("Filter branches, tags, or type a SHA…")
    expect(frame).toMatch(/▶ origin\/main\s+remote HEAD · a4c91f2/)
    expect(frame).toMatch(/origin\/release\/2\.4\s+remote · 77c0e12/)
    expect(frame).toContain("↑↓ choose · enter apply · esc cancel")
    await host.view.mockInput.typeText("ori")
    await host.settle()
    frame = host.frame()
    expect(frame).not.toContain("v1.0.0")
    expect(frame).not.toMatch(/^\s*│?\s*main\s/m)
    expect(frame).toContain("origin/dev")
    // ↓↓ then enter: the highlighted ref is validated through onApply and kept open on error.
    host.view.mockInput.pressArrow("down")
    host.view.mockInput.pressArrow("down")
    host.view.mockInput.pressEnter()
    await host.settle()
    expect(applied).toEqual(["origin/dev"])
    expect(host.frame()).toContain("Base origin/dev doesn't resolve")
    expect(host.open()).toBe(true)
    host.view.mockInput.pressArrow("up")
    host.view.mockInput.pressEnter()
    await host.settle()
    expect(await result).toBe("origin/release/2.4")
    expect(host.open()).toBe(false)
  } finally {
    host.view.renderer.destroy()
  }
})

test("§3 a typed value with no match is checked before it is applied; esc cancels", async () => {
  const host = await dialogHost()
  const applied: string[] = []
  try {
    const result = pickBase(host.ctx as never, { refs: REFS, onApply: (ref) => void applied.push(ref) })
    await host.settle()
    await host.view.mockInput.typeText("a..b")
    host.view.mockInput.pressEnter()
    await host.settle()
    expect(applied).toEqual([])
    expect(host.frame()).toContain('"a..b" is not a branch, tag or revision')
    host.escape()
    expect(await result).toBeUndefined()
  } finally {
    host.view.renderer.destroy()
  }
})

test("§7 ignore dialog returns the reason; Cancel returns undefined", async () => {
  const host = await dialogHost()
  try {
    const first = askIgnore(host.ctx as never, "CB-0005")
    await host.settle()
    saveFrame("D7-ignore", host.frame())
    expect(host.frame()).toContain("Ignore CB-0005?")
    expect(host.frame()).toContain("Hides it from the inbox. It isn't marked fixed.")
    expect(host.frame()).toContain("Restore it any time from •••.")
    expect(host.frame()).toContain("Reason (optional)")
    const area = host.view.renderer.root.findDescendantById("cb-ignore-dialog-text") as TextareaRenderable
    area.setText("Accepted risk")
    await host.click("cb-ignore-dialog-confirm")
    expect(await first).toBe("Accepted risk")
    const second = askIgnore(host.ctx as never, "CB-0006")
    await host.settle()
    await host.click("cb-ignore-dialog-cancel")
    expect(await second).toBeUndefined()
  } finally {
    host.view.renderer.destroy()
  }
})

const SETTINGS: SettingsResponse = {
  revision: 3,
  settings: { reviewerId: "Sherlock", base: "", display: { mascot: true, motion: true } },
  resolvedBase: "origin/main",
  agents: [
    { id: "plan", name: "Plan", mode: "primary", edits: false },
    { id: "Sherlock", name: "Sherlock", mode: "primary", edits: false },
    { id: "build", name: "Build", mode: "primary", edits: true },
  ],
  roles: { plan: "plan", task: "build", fixNow: "build", reviewer: "Sherlock" },
}

test("§8 settings persists the dispatch default target (ctx.storage) with reviewer, base and display", async () => {
  const host = await dialogHost(["build"])
  const stored: Record<string, any> = {}
  const storage = {
    store: (key: string, { initial }: { initial: object }) => {
      stored[key] ??= structuredClone(initial)
      return [stored[key], async (mutate: (draft: any) => void) => mutate(stored[key])] as const
    },
  }
  const prefs = createDispatchPreferences(storage as never)
  prefs.remember("interactive")
  const saved: any[] = []
  try {
    const done = openSettingsDialog(host.ctx as never, {
      load: async () => SETTINGS,
      refs: async () => REFS,
      defaultTarget: prefs.defaultTarget,
      providers: async () => [],
      save: async (draft) => {
        saved.push(draft)
        prefs.setDefault(draft.target)
      },
      maintenance: async () => {},
    })
    await host.settle()
    const frame = host.frame()
    saveFrame("D8-settings", frame)
    for (const text of [
      "Code Beaver settings",
      "REVIEW",
      "Reviewer",
      "Base",
      "origin/main · a4c91f2 (default)",
      "DISPATCH",
      "Default target",
      "(●) Plan",
      "( ) Task",
      "Plan agent",
      "Default · Plan",
      "Task agent",
      "Default · Build",
      "Fix Now with",
      "Default · Build",
      "Close",
      "Apply",
    ])
      expect(frame).toContain(text)
    const clickRow = async (id: string, row: number) => {
      const node = host.view.renderer.root.findDescendantById(id)!
      await host.view.mockMouse.click(node.x, node.y + row)
      await host.settle(1)
    }
    await clickRow("cb-settings-target", 1)
    await host.settle(3)
    // Drive the native select directly: move down to Off and submit.
    const motionSelect = host.view.renderer.root.findDescendantById("cb-settings-motion") as unknown as {
      focus(): void
      moveDown(): void
      submit(): void
    }
    motionSelect.focus()
    motionSelect.moveDown()
    motionSelect.submit?.() ?? void 0
    await host.settle(3)
    ;(host.view.renderer.root.findDescendantById("cb-settings-body") as ScrollBoxRenderable).scrollChildIntoView(
      "cb-settings-motion",
    )
    await host.settle(3)
    expect(host.frame()).toMatch(/Default target\s+\( \) Plan[^\n]*\n[^\n]*\(●\) Task/)
    expect(host.frame()).toMatch(/Animation\s+\( \) On[^\n]*\n[^\n]*\(●\) Off/)
    expect(host.frame()).not.toContain("Beaver banner")
    expect(host.frame()).toContain("DISPLAY")
    // The Export section pages into view with its language radios.
    const body = host.view.renderer.root.findDescendantById("cb-settings-body") as ScrollBoxRenderable
    body.scrollChildIntoView("cb-settings-report-language")
    await host.settle()
    await host.settle()
    expect(host.frame()).toContain("Report language")
    expect(host.frame()).toContain("(●) English")
    await host.settle()
    const scrolled = host.frame()
    expect(scrolled).toContain("EXPORT")
    expect(scrolled).toContain("Report language")
    expect(scrolled).toContain("(●) English")
    // Change ▸ leaves for the reviewer select and returns with the draft kept.
    await host.click("cb-settings-reviewer")
    await host.settle()
    expect(host.selects[0].title).toBe("Reviewer")
    // The reviewer picker keeps the eligible agents; the retained draft rows still show roles.
    expect(host.selects[0].options.map((option: { value: string }) => option.value).sort()).toEqual([
      "",
      "Sherlock",
      "build",
      "plan",
    ])
    expect(host.frame()).toContain("Build")
    expect(host.frame()).toContain("(●) Task")
    await host.click("cb-settings-maintenance")
    await host.settle()
    await host.settle()
    ;(host.view.renderer.root.findDescendantById("cb-settings-body") as ScrollBoxRenderable).scrollChildIntoView(
      "cb-settings-purge",
    )
    await host.settle()
    expect(host.frame()).toContain("Purge checkout data…")
    await host.click("cb-settings-apply")
    await done
    expect(saved).toEqual([
      {
        reviewerId: "build",
        planAgent: "",
        taskAgent: "",
        fixNowAgent: "",
        base: "",
        target: "task",
        mascot: true,
        motion: false,
        reportLanguage: "english",
        findingRetentionDays: 30,
        reviewDissolveDays: 15,
        dispatchModelProviders: [],
      },
    ])
    expect(stored[DISPATCH_STORAGE_KEY].defaultTarget).toBe("task")
    // A new default resets the remembered quick-dispatch choice to it.
    expect(prefs.target()).toBe("task")
    prefs.remember("interactive")
    expect(prefs.target()).toBe("interactive")
    expect(prefs.defaultTarget()).toBe("task")
  } finally {
    host.view.renderer.destroy()
  }
})
