/** @jsxImportSource @opentui/solid */
// Shared fixtures for the wireframe-S sidebar and §5/§6 panel tests: the S1 findings and
// fake controllers whose state lives in Solid signals.
import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { testRender } from "@opentui/solid"
import { ScrollBoxRenderable, type Renderable } from "@opentui/core"
import { PluginContextProvider } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import type { JSX } from "@opentui/solid"
import { createRoot, createSignal } from "solid-js"
import type { DispatchTarget, FixChoice, ReviewFinding } from "../src/contracts/review"
import type { SidebarController, LauncherController } from "../src/ui/sidebar/types"
import type { PanelController, PanelView } from "../src/ui/panel/types"
import type { GroupBy } from "../src/ui/state/grouping"
import type { Failure, LaunchScope, SidebarMode, StoredReview } from "../src/ui/state/sidebar-model"
import { flatten, groupFindings } from "../src/ui/state/grouping"
import { severityCounts } from "../src/ui/state/sidebar-model"
import { theme } from "./native-theme"

export function finding(overrides: Partial<ReviewFinding> & Pick<ReviewFinding, "id" | "title">): ReviewFinding {
  return {
    file: "src/modules/findings/adapters/driven/storage/checkout-store.ts",
    line: "244-268",
    severity: "High",
    type: "bug",
    context: "snapshot.findings = state.findings",
    problem:
      "A retained review must keep the evidence published for that snapshot. Copying a newer aggregate can pair an older patch with a different finding.",
    violation: "AGENTS.md › Preserve evidence provenance",
    proposedFix:
      "Build each retained snapshot from its own publication. Keep current triage and custom instructions separate.",
    state: "open",
    version: 1,
    createdAt: 1,
    history: [],
    occurrences: [],
    fixChoice: "recommended",
    ...overrides,
  }
}

/** The four findings of wireframe S1/S3. */
export function s1Findings(): ReviewFinding[] {
  return [
    finding({
      id: "CB-0005",
      title: "Keep snapshot evidence immutable",
      fixChoice: "steering",
      directive: { kind: "custom", text: "keep publication ids; don't touch the reader path", updatedAt: 2 },
    }),
    finding({
      id: "CB-0008",
      title: "Retry loop never backs off",
      line: 301,
      proposedFix: "Add exponential backoff with a 30 s cap",
    }),
    finding({
      id: "CB-0006",
      title: "Keep Explain inside narrow rows",
      severity: "Medium",
      type: "standards",
      file: "src/ui/sidebar/FindingsSidebar.tsx",
      line: "119-142",
    }),
    finding({
      id: "CB-0007",
      title: "Make focus visible on actions",
      severity: "Low",
      type: "logic",
      file: "src/ui/shared/Action.tsx, src/ui/shared/kit.ts; src/ui/panel/ReviewPanel.tsx",
      line: 12,
    }),
  ]
}

export const S1_REVIEW_AT = new Date(2026, 9, 25, 14, 2).getTime()

export function s1Review(overrides: Partial<StoredReview> = {}): StoredReview {
  return {
    id: "review-1",
    kind: "review",
    checkoutId: "c".repeat(64),
    sourceSessionId: "ses",
    scope: { mode: "all-vs-base", base: "origin/main" },
    baseRef: "origin/main",
    headRef: "f".repeat(40),
    sourceFingerprint: "fp",
    capturedPatch: "diff",
    changedFiles: Array.from({ length: 12 }, (_, i) => `file-${i}.ts`),
    createdAt: S1_REVIEW_AT,
    expiresAt: S1_REVIEW_AT + 30 * 86_400_000,
    summary: { counts: { High: 2, Medium: 1, Low: 1 }, findingIds: ["CB-0005", "CB-0008", "CB-0006", "CB-0007"] },
    steering: { detected: true, status: "Pass" },
    findings: [],
    ...overrides,
  } as StoredReview
}

export interface FakeSidebar extends SidebarController {
  calls: { name: string; args: unknown[] }[]
  set: {
    mode(mode: SidebarMode): void
    findings(findings: ReviewFinding[]): void
    failure(failure?: Failure): void
    confirmation(text?: string): void
    review(review?: StoredReview): void
    selected(ids: string[]): void
  }
}

export function fakeSidebar(
  init: {
    mode?: SidebarMode
    findings?: ReviewFinding[]
    review?: StoredReview
    display?: { mascot: boolean; motion: boolean }
  } = {},
) {
  return createRoot(() => {
    const calls: { name: string; args: unknown[] }[] = []
    const record =
      (name: string) =>
      (...args: unknown[]) => {
        calls.push({ name, args })
      }
    const [mode, setMode] = createSignal<SidebarMode>(init.mode ?? "summary")
    const [findings, setFindings] = createSignal(init.findings ?? s1Findings())
    const [selected, setSelected] = createSignal<ReadonlySet<string>>(new Set())
    const [currentId, setCurrentId] = createSignal<string>()
    const [groupBy, setGroupBy] = createSignal<GroupBy>("severity")
    const [target, setTarget] = createSignal<DispatchTarget>("interactive")
    const [failure, setFailure] = createSignal<Failure>()
    const [confirmation, setConfirmation] = createSignal<string>()
    const [review, setReview] = createSignal<StoredReview | undefined>("review" in init ? init.review : s1Review())
    const [scope, setScope] = createSignal<LaunchScope>("all-vs-base")
    const [range, setRange] = createSignal({ from: "", to: "" })
    const [focus, setFocus] = createSignal("")
    const launcher: LauncherController = {
      scope,
      setScope: (value) => {
        calls.push({ name: "setScope", args: [value] })
        setScope(value)
      },
      range,
      setRange: (which, value) => setRange((current) => ({ ...current, [which]: value })),
      baseLabel: () => "origin/main · a4c91f2",
      reviewerName: () => "Sherlock",
      focus,
      setFocus,
      preview: () => ({
        loading: false,
        files: Array.from({ length: 12 }, (_, i) => ({
          path: `f${i}.ts`,
          added: i < 4 ? 85 : 0,
          removed: i < 4 ? 30 : 0,
        })),
      }),
      changeBase: record("changeBase"),
      changeRangeRef: record("changeRangeRef"),
      changeReviewer: record("changeReviewer"),
      showFiles: record("showFiles"),
      start: record("start"),
    }
    const controller: FakeSidebar = {
      calls,
      set: {
        mode: setMode,
        findings: setFindings,
        failure: setFailure,
        confirmation: setConfirmation,
        review: setReview,
        selected: (ids) => setSelected(new Set(ids)),
      },
      mode,
      findings,
      selected,
      currentId,
      groupBy,
      setGroupBy: (by) => {
        calls.push({ name: "setGroupBy", args: [by] })
        setGroupBy(by)
      },
      dispatchView: () => ({ runs: {}, sent: new Set() }),
      review,
      counts: () => severityCounts(findings()),
      totalCounts: () => severityCounts(findings(), true),
      reviewerName: () => "Sherlock",
      branch: () => "feature/inbox",
      base: () => "origin/main",
      targetNames: () => ({ interactive: "Plan", task: "Build" }),
      target,
      setTarget: (value) => {
        calls.push({ name: "setTarget", args: [value] })
        setTarget(value)
      },
      display: () => init.display ?? { mascot: false, motion: false },
      busy: () => false,
      failure,
      activeRequest: () =>
        mode() === "running"
          ? {
              id: "req-1",
              sessionId: "ses",
              scope: "all-vs-base",
              status: "running",
              createdAt: Date.now() - 42_000,
              message: "Running",
              snapshot: {
                scope: { mode: "all-vs-base", base: "origin/main" },
                baseRef: "origin/main",
                headRef: "f".repeat(40),
                sourceFingerprint: "fp",
                capturedPatch: "",
                changedFiles: Array.from({ length: 12 }, (_, i) => `f${i}`),
                capturedAt: 1,
              },
            }
          : undefined,
      confirmation,
      ignoredCount: () => 1,
      hasResults: () => !!review() || findings().length > 0,
      launcherOpen: () => false,
      launcher,
      toggle: (id) => {
        calls.push({ name: "toggle", args: [id] })
        const next = new Set(selected())
        if (next.has(id)) next.delete(id)
        else next.add(id)
        setSelected(next)
      },
      selectAll: (ids) => {
        calls.push({ name: "selectAll", args: [ids] })
        setSelected(new Set([...selected(), ...ids]))
      },
      clear: () => {
        calls.push({ name: "clear", args: [] })
        setSelected(new Set<string>())
      },
      openFinding: (id) => {
        calls.push({ name: "openFinding", args: [id] })
        setCurrentId(id)
      },
      showLauncher: record("showLauncher"),
      closeLauncher: record("closeLauncher"),
      showPrevious: record("showPrevious"),
      openReport: record("openReport"),
      openPanel: record("openPanel"),
      openWorkspace: record("openWorkspace"),
      openDispatchSheet: record("openDispatchSheet"),
      dispatchNow: record("dispatchNow"),
      stopReview: record("stopReview"),
      chooseBase: record("chooseBase"),
      retry: record("retry"),
      more: record("more"),
    }
    return controller
  })
}

export function fakePanel(init: { findings?: ReviewFinding[]; view?: PanelView; selected?: string[] } = {}) {
  return createRoot(() => {
    const calls: { name: string; args: unknown[] }[] = []
    const record =
      (name: string) =>
      (...args: unknown[]) => {
        calls.push({ name, args })
      }
    const [findings, setFindings] = createSignal(init.findings ?? s1Findings())
    const [view, setView] = createSignal<PanelView>(init.view ?? "finding")
    const [currentId, setCurrentId] = createSignal(findings()[0]?.id)
    const [selected, setSelected] = createSignal<ReadonlySet<string>>(new Set(init.selected ?? []))
    const [choices, setChoices] = createSignal<Record<string, FixChoice>>({})
    const [texts, setTexts] = createSignal<Record<string, string>>({})
    const [target, setTarget] = createSignal<DispatchTarget>("interactive")
    const ordered = () => flatten(groupFindings(findings(), "severity"))
    const byId = (id: string) => findings().find((item) => item.id === id)
    const controller: PanelController & {
      calls: typeof calls
      setView: typeof setView
      setFindings: typeof setFindings
    } = {
      calls,
      setView,
      setFindings,
      view,
      finding: () => findings().find((item) => item.id === currentId()),
      ordered,
      selected,
      busy: () => false,
      error: () => undefined,
      display: () => ({ mascot: false, motion: false }),
      directory: () => "/work/checkout",
      toggle: (id) => {
        calls.push({ name: "toggle", args: [id] })
        const next = new Set(selected())
        if (next.has(id)) next.delete(id)
        else next.add(id)
        setSelected(next)
      },
      select: (id) => setCurrentId(id),
      prev: () => {
        if (view() === "dispatch") {
          const last = ordered().at(-1)
          if (last) {
            setCurrentId(last.id)
            setView("finding")
          }
          return
        }
        const index = ordered().findIndex((item) => item.id === currentId())
        if (index > 0) setCurrentId(ordered()[index - 1].id)
      },
      next: () => {
        if (view() === "dispatch") return
        const index = ordered().findIndex((item) => item.id === currentId())
        if (index >= 0 && index < ordered().length - 1) setCurrentId(ordered()[index + 1].id)
        else if (index >= 0) setView("dispatch")
      },
      close: record("close"),
      steeringText: (id) => texts()[id] ?? byId(id)?.directive?.text ?? "",
      fixChoice: (id) => choices()[id] ?? byId(id)?.fixChoice ?? "recommended",
      draft: () => undefined,
      editSteering: (id, text) => {
        calls.push({ name: "editSteering", args: [id, text] })
        setTexts((current) => ({ ...current, [id]: text }))
        if (text.trim()) setChoices((current) => ({ ...current, [id]: "steering" }))
      },
      chooseFix: (id, choice) => {
        calls.push({ name: "chooseFix", args: [id, choice] })
        setChoices((current) => ({ ...current, [id]: choice }))
      },
      resolveDraft: record("resolveDraft"),
      discardDraft: record("discardDraft"),
      document: record("document"),
      ignore: record("ignore"),
      restore: record("restore"),
      markResolved: record("markResolved"),
      batchTriage: record("batchTriage"),
      explain: record("explain"),
      canExplain: () => true,
      applyPatch: record("applyPatch"),
      openDispatchSheet: () => setView("dispatch"),
      dispatchItems: () => findings().filter((item) => selected().has(item.id)),
      target,
      setTarget: (value) => {
        calls.push({ name: "setTarget", args: [value] })
        setTarget(value)
      },
      send: record("send"),
      openFinding: (id) => {
        calls.push({ name: "openFinding", args: [id] })
        setCurrentId(id)
        setView("finding")
      },
      review: () => s1Review(),
      reviewerName: () => "Sherlock",
      targetNames: () => ({ interactive: "Plan", task: "Build" }),
    }
    return controller
  })
}

/** Renders inside the plugin context with the prototype dark palette. */
export async function mount(
  element: () => JSX.Element,
  size: { width: number; height: number },
  ctx: Partial<Context> = {},
) {
  const view = await testRender(
    () => <PluginContextProvider value={{ theme, ...ctx } as unknown as Context}>{element()}</PluginContextProvider>,
    size,
  )
  const settle = async (rounds = 3) => {
    for (let i = 0; i < rounds; i++) {
      await Bun.sleep(15)
      await view.renderOnce()
    }
  }
  const click = async (id: string) => {
    await view.renderOnce()
    const node = view.renderer.root.findDescendantById(id)
    if (!node) throw new Error(`No renderable ${id}`)
    let parent: Renderable | null = node.parent
    while (parent) {
      if (
        parent instanceof ScrollBoxRenderable &&
        (node.y < parent.y || node.y + node.height > parent.y + parent.height)
      ) {
        parent.scrollChildIntoView(node.id)
        await settle(1)
      }
      parent = parent.parent
    }
    await view.mockMouse.click(node.x, node.y)
    await settle(1)
  }
  /** The frame without trailing blank space, for comparing with the wireframes. */
  const frame = () =>
    view
      .captureCharFrame()
      .split("\n")
      .map((line) => line.replace(/\s+$/, ""))
      .join("\n")
      .replace(/\n+$/, "")
  /** Markdown renders asynchronously: render until `text` shows (or give up after ~2 s). */
  const waitFor = async (text: string, timeout = 2000) => {
    const end = Date.now() + timeout
    while (!frame().includes(text) && Date.now() < end) await settle(1)
    return frame()
  }
  /** Clicks `row` cells below the top of a renderable (a row of a native select). */
  const clickAt = async (id: string, row: number) => {
    await view.renderOnce()
    const node = view.renderer.root.findDescendantById(id)
    if (!node) throw new Error(`No renderable ${id}`)
    await view.mockMouse.click(node.x, node.y + row)
    await settle(1)
  }
  return { view, settle, click, clickAt, frame, waitFor }
}

/** With CB_FRAMES_DIR set, writes a rendered frame as text (for comparing with the wireframes by eye). */
export function saveFrame(name: string, frame: string) {
  const directory = process.env.CB_FRAMES_DIR
  if (!directory) return
  mkdirSync(directory, { recursive: true })
  const text = frame
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""))
    .join("\n")
    .replace(/\n+$/, "")
  writeFileSync(path.join(directory, `${name}.txt`), `${text}\n`)
}
