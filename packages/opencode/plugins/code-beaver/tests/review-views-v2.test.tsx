/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { createCodeBeaverApp } from "../src/ui/app"
import { createWorkspaceController, type CheckoutSnapshot } from "../src/ui/state/workspace-controller"
import { Sidebar } from "../src/ui/sidebar/Sidebar"
import { ReviewPanel } from "../src/ui/panel/ReviewPanel"
import { finding, s1Review, mount } from "./ui-fixtures-v2"
import { theme, lightTheme } from "./native-theme"
import { findingExcerpt } from "../src/ui/chat/review-cards"
import { fileUrl } from "../src/ui/panel/FindingDetail"

type Dialog = { title: string; options: { title: string; value: unknown }[] }

async function fixture() {
  const now = Date.now()
  const shared = finding({ id: "shared", title: "Shared" })
  const onlyA = finding({ id: "only-a", title: "Only A" })
  const onlyB = finding({ id: "only-b", title: "Only B" })
  const misc = finding({ id: "misc", title: "Ungrouped" })
  let snapshot: CheckoutSnapshot = {
    checkoutId: "checkout",
    canonicalDirectory: "/work/checkout",
    scopeRef: "refs/heads/feature",
    revision: 1,
    epoch: 0,
    findings: [shared, onlyA, onlyB, misc],
    dispatches: [],
    reviews: [
      s1Review({
        id: "A",
        name: "Authentication security",
        createdAt: now - 200,
        expiresAt: now + 86400000,
        summary: { counts: { High: 2, Medium: 0, Low: 0 }, findingIds: ["shared", "only-a"] },
      }),
      s1Review({
        id: "B",
        name: "API regression",
        createdAt: now - 100,
        expiresAt: now + 86400000,
        summary: { counts: { High: 2, Medium: 0, Low: 0 }, findingIds: ["shared", "only-b"] },
      }),
    ],
  }
  let choice: unknown = "misc"
  for (const item of snapshot.findings)
    item.occurrences = snapshot.reviews
      .filter((review) => review.summary.findingIds.includes(item.id))
      .map((review) => ({ reviewId: review.id, sessionId: "session", at: review.createdAt }))
  const calls: { method: string; input: any }[] = []
  const prompts: { sessionID: string; text: string }[] = []
  const copied: string[] = []
  const toasts: { message: string; variant: string }[] = []
  const dialogs: Dialog[] = []
  let shown: (() => unknown) | undefined
  let promptError: Error | undefined
  let clipboardEnabled = true
  const rpc = new Proxy(
    {
      "state.get": async () => structuredClone(snapshot),
    },
    {
      get(target, key: string) {
        if (key === "state.get") return target[key]
        return async (input: any) => {
          calls.push({ method: key, input })
          if (key === "review.dissolve") {
            snapshot.reviews.find((r) => r.id === input.reviewId)!.dissolvedAt = Date.now()
            snapshot.revision++
          }
          if (key === "review.rename") snapshot.reviews.find((r) => r.id === input.reviewId)!.name = input.name
          if (key === "report.export") return { path: "docs/reports/report.md" }
          if (key === "findings.export") return { path: "docs/reports/findings.md", language: "english" }
          if (key === "browser.start") return { id: "browser", status: "preparing" }
          if (key === "dispatch.status") return { records: [], runs: {} }
          return {}
        }
      },
    },
  )
  const workspace = createWorkspaceController(rpc as never)
  const app = createCodeBeaverApp(
    {
      theme,
      client: {
        session: {
          prompt: async (input: { sessionID: string; text: string }) => {
            if (promptError) throw promptError
            prompts.push(input)
          },
        },
      },
      renderer: { copyToClipboardOSC52: (text: string) => (copied.push(text), clipboardEnabled) },
      ui: {
        panel: { open: () => true },
        toast: { show: (input: { message: string; variant: string }) => toasts.push(input) },
        dialog: {
          select: async (dialog: Dialog) => {
            dialogs.push(dialog)
            return choice
          },
          prompt: async () => "Renamed security",
          show: (render: () => unknown) => {
            shown = render
          },
          clear: () => {
            shown = undefined
          },
        },
      },
    } as never,
    rpc as never,
    workspace,
    { display: () => ({ mascot: false, motion: false }), settings: () => undefined, refreshSettings: async () => {} },
  )
  workspace.navigate("session")
  await workspace.refresh()
  return {
    app,
    workspace,
    calls,
    prompts,
    copied,
    toasts,
    dialogs,
    /** The body of the open `dialog.show` modal, if any. */
    shown: () => shown,
    failPrompt: (error?: Error) => (promptError = error),
    clipboard: (enabled: boolean) => (clipboardEnabled = enabled),
    state: () => snapshot,
    update: (next: CheckoutSnapshot) => {
      snapshot = next
    },
    choose: (next: unknown) => {
      choice = next
    },
    dispose: () => {
      app.dispose()
      workspace.dispose()
    },
  }
}

test("Copy copies only the structured excerpt, while Check sends once in the current session without touching a draft", async () => {
  const f = await fixture()
  try {
    f.workspace.editDirective("shared", "Unsent steering draft")
    const item = f.state().findings.find((finding) => finding.id === "shared")!
    const excerpt = findingExcerpt(item, "checkout · reset 0", item.occurrences.at(-1)?.sourceFingerprint)
    f.app.panel.copy?.("shared")
    expect(f.copied).toEqual([excerpt])
    expect(f.prompts).toHaveLength(0)
    f.app.panel.check?.("shared")
    await Bun.sleep(5)
    expect(f.prompts).toHaveLength(1)
    expect(f.prompts[0].sessionID).toBe("session")
    expect(f.prompts[0].text).toContain(excerpt + "\n\ncheck if this issue is still in repo")
    expect(f.prompts[0].text).toContain("code_beaver_resolve")
    expect(f.workspace.draftFor("shared")?.text).toBe("Unsent steering draft")
    expect(f.calls.some((call) => call.method === "finding.check" || call.method === "finding.resolve")).toBe(false)
  } finally {
    f.dispose()
  }
})

test("Copy refusal and Check send failure report failure without a false success or a resolution", async () => {
  const f = await fixture()
  try {
    f.clipboard(false)
    f.app.panel.copy?.("shared")
    expect(f.toasts.at(-1)?.variant).toBe("warning")
    f.failPrompt(new Error("send refused"))
    f.app.panel.check?.("shared")
    await Bun.sleep(5)
    expect(f.prompts).toHaveLength(0)
    expect(f.toasts.at(-1)?.message).toContain("send refused")
    expect(f.calls.some((call) => call.method === "finding.check" || call.method === "finding.resolve")).toBe(false)
  } finally {
    f.dispose()
  }
})

test("selected review survives polls, scopes navigation, preserves drafts and clears hidden selections", async () => {
  const f = await fixture()
  try {
    f.workspace.selectFindings(["only-b"])
    f.workspace.editDirective("only-b", "Keep this draft")
    f.app.sidebar.openReview?.("A")
    expect(f.app.panel.review()?.id).toBe("A")
    expect(f.app.panel.ordered().map((r) => r.id)).toEqual(["shared", "only-a"])
    expect([...f.workspace.selectedIds()]).toEqual([])
    expect(f.workspace.draftFor("only-b")?.text).toBe("Keep this draft")
    await f.workspace.refresh()
    expect(f.app.panel.review()?.id).toBe("A")
    f.app.panel.openFinding("shared")
    f.app.panel.next()
    expect(f.app.panel.finding()?.id).toBe("only-a")
    f.app.panel.prev()
    expect(f.app.panel.finding()?.id).toBe("shared")
  } finally {
    f.dispose()
  }
})

test("older-review export explicitly targets it and dissolution preserves findings", async () => {
  const f = await fixture()
  try {
    f.app.sidebar.openReview?.("A")
    f.app.panel.exportReview?.()
    await Bun.sleep(5)
    expect(f.calls.find((call) => call.method === "report.export")?.input.reviewId).toBe("A")
    // The Plannotator "Code" chooser is gone: no viewer request exists.
    expect(f.app.panel.chooseCapturedDiff).toBeUndefined()
    const before = structuredClone(f.state().findings)
    f.app.panel.dissolveReview?.()
    await Bun.sleep(5)
    expect(f.app.panel.viewLabel?.()).toBe("All findings")
    expect(f.state().findings).toEqual(before)
    f.choose("misc")
    f.app.sidebar.chooseReview?.()
    await Bun.sleep(5)
    expect(f.app.panel.viewLabel?.()).toBe("Misc")
    expect(f.app.panel.ordered().map((r) => r.id)).toEqual(["only-a", "misc"])
    expect(f.calls.filter((call) => call.method === "finding.check")).toHaveLength(0)
  } finally {
    f.dispose()
  }
})

test("real scope changes invalidate review selection but same-scope refreshes and closed findings do not", async () => {
  const f = await fixture()
  try {
    f.app.sidebar.openReview?.("A")
    f.update({ ...f.state(), revision: 2, findings: f.state().findings.map((r) => ({ ...r, state: "fixed" })) })
    await f.workspace.refresh()
    expect(f.app.panel.review()?.id).toBe("A")
    expect(f.app.panel.inspection?.()).toBe("report")
    f.update({ ...f.state(), checkoutId: "other", scopeRef: "refs/heads/other", revision: 0 })
    await f.workspace.refresh()
    expect(f.app.panel.viewLabel?.()).toBe("All findings")
  } finally {
    f.dispose()
  }
})

for (const palette of [theme, lightTheme])
  for (const width of [30, 80])
    test(`named cards are clickable and selected summary has a view selector at ${width}/${palette === theme ? "dark" : "light"}`, async () => {
      const f = await fixture()
      const side = await mount(() => <Sidebar controller={f.app.sidebar} />, { width, height: 30 }, { theme: palette })
      try {
        await side.settle()
        expect(side.frame()).toContain(width === 30 ? "API" : "API regression")
        await side.click("cb-review-A")
        expect(f.app.panel.review()?.id).toBe("A")
        expect(f.app.panel.view()).toBe("report")
      } finally {
        side.view.renderer.destroy()
        f.dispose()
      }
    })

test("a review card's ✓ button resolves every open finding in that review, then dissolves it", async () => {
  const f = await fixture()
  const side = await mount(() => <Sidebar controller={f.app.sidebar} />, { width: 80, height: 30 })
  try {
    await side.settle()
    await side.click("cb-review-resolve-dissolve-B")
    await side.settle()
    expect(f.calls.map((call) => call.method)).not.toContain("review.dissolve")
    const call = f.calls.find((item) => item.method === "review.resolveAndDissolve")
    expect(call?.input).toMatchObject({ reviewId: "B" })
    expect(typeof call?.input.actionID).toBe("string")
    // Clicking the button never opens that review (its own mouse-up stops the card's).
    expect(f.app.panel.review()?.id).not.toBe("B")
  } finally {
    side.view.renderer.destroy()
    f.dispose()
  }
})

test("sidebar export targets the clicked card instead of the selected review", async () => {
  const f = await fixture()
  f.app.sidebar.openReview?.("A")
  const side = await mount(() => <Sidebar controller={f.app.sidebar} />, { width: 30, height: 30 })
  try {
    await side.settle()
    await side.click("cb-review-export-B")
    await side.settle()
    expect(f.calls.filter((call) => call.method === "report.export").map((call) => call.input.reviewId)).toEqual(["B"])
    expect(f.calls.some((call) => call.method === "review.resolveAndDissolve")).toBe(false)
    expect(f.app.panel.review()?.id).toBe("A")
  } finally {
    side.view.renderer.destroy()
    f.dispose()
  }
})

test("All/Misc summary renders findings without borrowing another review's historical report", async () => {
  const f = await fixture()
  f.app.panel.openRetainedReport?.()
  const panel = await mount(() => <ReviewPanel controller={f.app.panel} />, { width: 80, height: 40 })
  try {
    await panel.settle()
    expect(panel.frame()).toContain("All findings")
    expect(panel.view.renderer.root.findDescendantById("cb-review-carousel")).toBeDefined()
    expect(panel.view.renderer.root.findDescendantById("cb-recheck-all")).toBeUndefined()
    expect(panel.view.renderer.root.findDescendantById("cb-review-findings")).toBeDefined()
    expect(panel.frame()).toContain("Shared")
    expect(panel.frame()).toContain("Only B")
    await panel.click("cb-review-next")
    await panel.settle()
    expect(panel.frame()).toContain("Misc")
    expect(f.app.panel.ordered().map((finding) => finding.title)).toContain("Ungrouped")
    expect(f.app.panel.ordered().map((finding) => finding.title)).not.toContain("Only B")
    expect(panel.frame()).toContain("Ungrouped")
    expect(panel.frame()).not.toContain("Only B")
  } finally {
    panel.view.renderer.destroy()
    f.dispose()
  }
})

test("summary carousel opens review menu and findings return to their parent summary", async () => {
  const f = await fixture()
  f.app.sidebar.openReview?.("A")
  const panel = await mount(() => <ReviewPanel controller={f.app.panel} />, { width: 80, height: 40 })
  try {
    await panel.settle()
    expect(panel.frame()).toContain("Authentication security")
    expect(panel.view.renderer.root.findDescendantById("cb-recheck-all")).toBeUndefined()
    expect(panel.frame()).toContain("Shared")
    expect(f.app.panel.ordered().map((finding) => finding.title)).toContain("Only A")
    expect(panel.frame()).not.toContain("Only B")
    await panel.click("cb-review-more")
    expect(panel.view.renderer.root.findDescendantById("cb-review-menu")).toBeDefined()
    expect(panel.frame()).toContain("Dissolve review")
    expect(panel.frame()).not.toContain("Recheck this review")
    await panel.click("cb-menu-backdrop")
    await panel.click("cb-review-findings")
    expect(f.app.panel.view()).toBe("finding")
    await panel.click("cb-back-to-review-summary")
    expect(f.app.panel.view()).toBe("report")
    expect(f.app.panel.review()?.id).toBe("A")
  } finally {
    panel.view.renderer.destroy()
    f.dispose()
  }
})

test("sidebar global graph opens All findings regardless of the selected review", async () => {
  const f = await fixture()
  f.app.sidebar.openReview?.("A")
  const side = await mount(() => <Sidebar controller={f.app.sidebar} />, { width: 40, height: 30 })
  try {
    await side.settle()
    await side.click("cb-open-all-findings")
    expect(f.app.panel.viewLabel?.()).toBe("All findings")
    expect(f.app.panel.ordered()).toHaveLength(4)
  } finally {
    side.view.renderer.destroy()
    f.dispose()
  }
})

test("workspace sidebar follows summary selection and switches to findings on detail", async () => {
  const f = await fixture()
  f.app.sidebar.openReview?.("A")
  const panel = await mount(
    () => (
      <ReviewPanel
        controller={f.app.panel}
        sidebar={f.app.sidebar}
        panel={{ presentation: "fullscreen", width: 120, focused: true }}
      />
    ),
    { width: 120, height: 42 },
  )
  try {
    await panel.settle()
    expect(panel.view.renderer.root.findDescendantById("cb-workspace-reviews")).toBeDefined()
    expect(panel.frame()).toContain("▸ Authentica")
    const exportB = panel.view.renderer.root.findDescendantById("cb-review-export-B")!
    exportB.focus()
    await panel.settle()
    expect(panel.frame()).toContain("Export report")
    panel.view.mockInput.pressEnter()
    await panel.settle()
    expect(f.calls.filter((call) => call.method === "report.export").map((call) => call.input.reviewId)).toEqual(["B"])
    expect(f.calls.some((call) => call.method === "review.resolveAndDissolve")).toBe(false)
    expect(f.app.panel.review()?.id).toBe("A")
    await panel.click("cb-workspace-review-B")
    expect(f.app.panel.review()?.id).toBe("B")
    expect(panel.frame()).toContain("▸ API regression")
    await panel.click("cb-review-findings")
    expect(panel.view.renderer.root.findDescendantById("cb-workspace-reviews")).toBeUndefined()
    expect(panel.view.renderer.root.findDescendantById("cb-title-only-b")).toBeDefined()
    // New header: Back shares the leading column with the Resolve checkmark; Check and Explain
    // are one-row utilities on the filepath row.
    const back = panel.view.renderer.root.findDescendantById("cb-back-to-review-summary")!
    const resolve = panel.view.renderer.root.findDescendantById("cb-resolve")!
    const check = panel.view.renderer.root.findDescendantById("cb-check")!
    const copy = panel.view.renderer.root.findDescendantById("cb-copy")!
    const explain = panel.view.renderer.root.findDescendantById("cb-explain")!
    expect(panel.view.renderer.root.findDescendantById("cb-code-review")).toBeUndefined()
    expect(panel.view.renderer.root.findDescendantById("cb-panel-code")).toBeUndefined()
    expect([back.height, resolve.height]).toEqual([3, 3])
    expect(back.y).toBe(resolve.y)
    expect(back.x).toBeLessThan(resolve.x)
    expect(check.y).toBe(explain.y)
    expect(copy.y).toBe(check.y)
    expect(copy.x).toBeGreaterThan(check.x)
    expect(check.y).toBe(back.y)
    await panel.click("cb-back-to-review-summary")
    expect(panel.view.renderer.root.findDescendantById("cb-workspace-reviews")).toBeDefined()
    expect(panel.frame()).toContain("▸ API regression")
  } finally {
    panel.view.renderer.destroy()
    f.dispose()
  }
})

test("hidden selections cannot dispatch after changing the findings view", async () => {
  const f = await fixture()
  try {
    f.app.sidebar.openReview?.("A")
    f.workspace.selectFindings(["only-b"])
    f.app.sidebar.dispatchNow()
    await Bun.sleep(5)
    expect(f.calls.some((call) => call.method === "dispatch.send")).toBe(false)
  } finally {
    f.dispose()
  }
})

test("only three recent cards are stacked; older reviews remain selectable and cards support Enter", async () => {
  const f = await fixture()
  const now = Date.now()
  f.update({
    ...f.state(),
    revision: 2,
    reviews: [
      ...f.state().reviews,
      s1Review({ id: "C", name: "Third review", createdAt: now, expiresAt: now + 86400000 }),
      s1Review({ id: "D", name: "Fourth review", createdAt: now + 1, expiresAt: now + 86400000 }),
    ],
  })
  await f.workspace.refresh()
  const side = await mount(() => <Sidebar controller={f.app.sidebar} />, { width: 40, height: 30 })
  try {
    await side.settle()
    expect(side.frame()).toContain("Fourth rev")
    expect(side.frame()).toContain("Third revi")
    expect(side.view.renderer.root.findDescendantById("cb-review-A")).toBeUndefined()
    side.view.renderer.root.findDescendantById("cb-review-C")!.focus()
    side.view.mockInput.pressEnter()
    await side.settle()
    expect(f.app.panel.review()?.id).toBe("C")
    expect(side.view.renderer.root.findDescendantById("cb-sidebar-code")).toBeUndefined()
    f.choose({ reviewId: "A" })
    f.app.sidebar.chooseReview?.()
    await side.settle()
    expect(f.app.panel.review()?.id).toBe("A")
  } finally {
    side.view.renderer.destroy()
    f.dispose()
  }
})

for (const presentation of ["panel", "fullscreen"] as const)
  test(`finding link and Explain remain, with no Plannotator Code chooser, from ${presentation}`, async () => {
    const f = await fixture()
    const findingId = presentation === "panel" ? "shared" : "misc"
    const item = f.state().findings.find((finding) => finding.id === findingId)!
    item.file = "src/my file.ts"
    item.line = "7–9"
    await f.workspace.refresh()
    f.app.panel.selectReview?.(presentation === "panel" ? undefined : "misc")
    f.app.panel.openFinding(findingId)
    const panel = await mount(
      () => (
        <ReviewPanel
          controller={f.app.panel}
          sidebar={f.app.sidebar}
          panel={{ presentation, width: 52, focused: true }}
        />
      ),
      { width: 52, height: 32 },
    )
    try {
      await panel.settle()
      expect(panel.view.renderer.root.findDescendantById("cb-code-review")).toBeUndefined()
      expect(panel.view.renderer.root.findDescendantById("cb-explain")).toBeDefined()
      expect(panel.view.renderer.root.findDescendantById("cb-finding-file")).toBeDefined()
      expect(panel.frame()).toContain("src/my file.ts:7")
      expect(fileUrl(f.app.panel.directory(), item.file, item.line)).toBe(
        "file:///work/checkout/src/my%20file.ts#L7-L9",
      )
      expect(panel.view.renderer.root.findDescendantById("cb-panel-code")).toBeUndefined()
      expect(f.app.panel.viewLabel?.()).toBe(presentation === "panel" ? "All findings" : "Misc")
    } finally {
      panel.view.renderer.destroy()
      f.dispose()
    }
  })

test("automatic dissolution refresh falls back to All and leaves every current finding available", async () => {
  const f = await fixture()
  try {
    f.app.sidebar.openReview?.("A")
    const before = structuredClone(f.state().findings)
    f.update({
      ...f.state(),
      revision: 2,
      reviews: f.state().reviews.map((review) => (review.id === "A" ? { ...review, dissolvedAt: Date.now() } : review)),
    })
    await f.workspace.refresh()
    expect(f.app.panel.viewLabel?.()).toBe("All findings")
    expect(f.app.panel.ordered()).toHaveLength(4)
    expect(f.state().findings).toEqual(before)
  } finally {
    f.dispose()
  }
})

test("resolved findings remain readable from the summary without joining the dispatch inbox", async () => {
  const f = await fixture()
  const fixed = {
    ...f.state().findings.find((item) => item.id === "shared")!,
    state: "fixed" as const,
    lastFixedAt: Date.now(),
    resolution: { kind: "reported" as const, actor: "user", at: Date.now() },
  }
  f.update({
    ...f.state(),
    revision: 2,
    findings: f.state().findings.map((item) => (item.id === fixed.id ? fixed : item)),
  })
  await f.workspace.refresh()
  f.app.sidebar.openReview?.("A")
  const panel = await mount(() => <ReviewPanel controller={f.app.panel} />, { width: 80, height: 60 })
  try {
    await panel.settle()
    expect(f.app.panel.resolvedFindings?.().map((item) => item.id)).toEqual(["shared"])
    expect(f.app.panel.ordered().map((item) => item.id)).toEqual(["only-a"])
    expect(panel.view.renderer.root.findDescendantById("cb-section-resolved-body")).toBeDefined()
    expect(panel.view.renderer.root.findDescendantById("cb-report-select-shared")).toBeUndefined()
    await panel.click("cb-report-select-top")
    expect([...f.workspace.selectedIds()]).toEqual(["only-a"])
    await panel.click("cb-report-row-shared")
    expect(f.app.panel.finding()?.id).toBe("shared")
    expect(f.app.panel.inspection?.()).toBe("finding")
    expect(panel.frame()).toContain("Resolved")
    expect(panel.view.renderer.root.findDescendantById("cb-problem")).toBeDefined()
    expect(panel.view.renderer.root.findDescendantById("cb-context")).toBeDefined()
    f.app.panel.copy?.("shared")
    expect(f.copied[0]).toContain(fixed.problem)
    await panel.click("cb-back-to-review-summary")
    expect(f.app.panel.review()?.id).toBe("A")
    expect(f.app.panel.resolvedFindings?.()[0].resolution).toEqual(fixed.resolution)
  } finally {
    panel.view.renderer.destroy()
    f.dispose()
  }
})

test("all-resolved dissolved reviews keep their findings consultable in All and Misc after refresh", async () => {
  const f = await fixture()
  const now = Date.now()
  f.update({
    ...f.state(),
    revision: 2,
    findings: f.state().findings.map((item, index) => ({ ...item, state: "fixed", lastFixedAt: now + index })),
    reviews: f.state().reviews.map((review) => ({ ...review, dissolvedAt: now })),
  })
  await f.workspace.refresh()
  f.app.panel.openRetainedReport?.()
  const panel = await mount(() => <ReviewPanel controller={f.app.panel} />, { width: 80, height: 60 })
  try {
    await panel.settle()
    expect(f.app.panel.ordered()).toEqual([])
    expect(f.app.panel.resolvedFindings?.().map((item) => item.id)).toEqual(["misc", "only-b", "only-a", "shared"])
    expect(panel.frame()).toContain("RESOLVED FINDINGS")
    expect(panel.frame()).toContain("Shared")
    await panel.click("cb-report-row-only-a")
    expect(f.app.panel.finding()?.id).toBe("only-a")
    await f.workspace.refresh()
    expect(f.app.panel.finding()?.id).toBe("only-a")
    expect(f.app.panel.inspection?.()).toBe("finding")
    await panel.click("cb-back-to-review-summary")
    f.app.panel.selectReview?.("misc")
    await panel.settle()
    const row = panel.view.renderer.root.findDescendantById("cb-report-row-shared")!
    row.focus()
    panel.view.mockInput.pressEnter()
    await panel.settle()
    expect(f.app.panel.finding()?.id).toBe("shared")
    expect([...f.workspace.selectedIds()]).toEqual([])
    expect(f.calls.some((call) => call.method === "dispatch.send" || call.method === "finding.resolve")).toBe(false)
  } finally {
    panel.view.renderer.destroy()
    f.dispose()
  }
})

for (const noActiveReports of [false, true])
  test(`sidebar resolved archive includes dissolved reports with ${noActiveReports ? "no" : "another selected"} active report`, async () => {
    const f = await fixture()
    const now = Date.now()
    f.update({
      ...f.state(),
      revision: 2,
      findings: f
        .state()
        .findings.map((item) => (item.id === "only-b" ? { ...item, state: "fixed", lastFixedAt: now } : item)),
      reviews: f
        .state()
        .reviews.map((review) => (noActiveReports || review.id === "B" ? { ...review, dissolvedAt: now } : review)),
    })
    await f.workspace.refresh()
    if (!noActiveReports) f.app.sidebar.openReview?.("A")
    const side = await mount(() => <Sidebar controller={f.app.sidebar} />, { width: 40, height: 30 })
    try {
      await side.settle()
      expect(side.frame()).toContain("Resolved findings (1)")
      expect(f.app.sidebar.reviews?.().map((review) => review.id)).not.toContain("B")
      await side.click("cb-sidebar-resolved")
      await side.settle()
      const body = f.shown()
      expect(body).toBeDefined()
      const modal = await mount(() => body!() as never, { width: 70, height: 40 })
      try {
        await modal.settle()
        expect(modal.frame()).toContain("Resolved & export")
        // The Findings tab opens on resolved findings only.
        expect(modal.view.renderer.root.findDescendantById("cb-export-finding-only-b")).toBeDefined()
        expect(modal.view.renderer.root.findDescendantById("cb-export-finding-only-a")).toBeUndefined()
        await modal.click("cb-export-open-only-b")
        expect(f.shown()).toBeUndefined()
      } finally {
        modal.view.renderer.destroy()
      }
      expect(f.app.panel.viewLabel?.()).toBe("All findings")
      expect(f.app.panel.finding()?.id).toBe("only-b")
      expect(f.app.panel.finding()?.state).toBe("fixed")
      expect(f.app.panel.inspection?.()).toBe("finding")
      expect(f.app.panel.view()).toBe("finding")
    } finally {
      side.view.renderer.destroy()
      f.dispose()
    }
  })

test("Resolved & export: export a dissolved review, and a multi-selection of findings", async () => {
  const f = await fixture()
  const now = Date.now()
  f.update({
    ...f.state(),
    revision: 2,
    findings: f
      .state()
      .findings.map((item) =>
        item.id === "only-b" || item.id === "shared" ? { ...item, state: "fixed", lastFixedAt: now } : item,
      ),
    reviews: f.state().reviews.map((review) => (review.id === "B" ? { ...review, dissolvedAt: now } : review)),
  })
  await f.workspace.refresh()
  f.app.sidebar.more("exports")
  const body = f.shown()
  expect(body).toBeDefined()
  const modal = await mount(() => body!() as never, { width: 80, height: 40 })
  try {
    await modal.settle()
    // Reviews tab, resolved filter: only the dissolved review B.
    expect(modal.view.renderer.root.findDescendantById("cb-export-review-B")).toBeDefined()
    expect(modal.view.renderer.root.findDescendantById("cb-export-review-A")).toBeUndefined()
    expect(modal.frame()).toContain("API regression")
    expect(modal.frame()).toContain("2/2 resolved")
    await modal.click("cb-export-review-export-B")
    await modal.settle()
    expect(f.calls.filter((call) => call.method === "report.export").map((call) => call.input.reviewId)).toEqual(["B"])
    expect(modal.frame()).toContain("docs/reports/report.md")

    // Findings tab: pick two resolved findings and export them together.
    await modal.click("cb-export-tab-findings")
    await modal.click("cb-export-check-only-b")
    await modal.click("cb-export-check-shared")
    expect(modal.frame()).toContain("Export selected (2)")
    await modal.click("cb-export-selected")
    await modal.settle()
    const exported = f.calls.find((call) => call.method === "findings.export")
    expect(exported?.input.findingIds.sort()).toEqual(["only-b", "shared"])
    expect(modal.frame()).toContain("docs/reports/findings.md")

    // "Findings ▸" on a review scopes the list to it and preselects every member, open ones included.
    await modal.click("cb-export-tab-reviews")
    await modal.click("cb-export-filter-all")
    await modal.click("cb-export-review-findings-A")
    expect(modal.view.renderer.root.findDescendantById("cb-export-finding-only-a")).toBeDefined()
    expect(modal.view.renderer.root.findDescendantById("cb-export-finding-only-b")).toBeUndefined()
    expect(modal.frame()).toContain("Export selected (2)")
  } finally {
    modal.view.renderer.destroy()
    f.dispose()
  }
})
