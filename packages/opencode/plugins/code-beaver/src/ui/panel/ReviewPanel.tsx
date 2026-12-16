/** @jsxImportSource @opentui/solid */
// The session panel: finding detail (§5), the dispatch sheet (§6) or the report view. Expanded
// (fullscreen) with the sidebar controller it is the workspace: the sidebar list beside the
// open finding, laid out for the terminal's size.
import { createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import * as Solid from "solid-js"
import type { BoxRenderable } from "@opentui/core"
import type { PanelInput } from "@opencode/plugin/tui/context"
import { usePlugin } from "@opencode/plugin/tui"
import { BeaverStatus } from "../shared/BeaverStatus.tsx"
import { Rule, Segmented } from "../shared/Controls.tsx"
import { role } from "../shared/kit.ts"
import { Sidebar } from "../sidebar/Sidebar.tsx"
import type { SidebarController } from "../sidebar/types"
import { COLLAPSE_LABEL, EXPAND_LABEL, PanelHostContext } from "./chrome.tsx"
import { PANEL_NAME } from "./name.ts"
import { SectionStateContext } from "./Section.tsx"
import { DispatchSheet } from "./DispatchSheet.tsx"
import { FindingDetail } from "./FindingDetail.tsx"
import { ReportView } from "./ReportView.tsx"
import type { PanelController } from "./types"
import { Toolbar, type ToolbarAction } from "../shared/Toolbar.tsx"
import { fitToolbar } from "../state/toolbar-layout.ts"

export type WorkspaceLayout =
  /** Wide: list and detail side by side, two-line rows. */
  | { kind: "split"; list: number; roomy: boolean }
  /** Too narrow for two panes: one pane at a time, switched from the bar. */
  | { kind: "tabs" }

/** The workspace layout for a terminal `width` columns wide. */
export function workspaceLayout(width: number): WorkspaceLayout {
  if (width >= 150) return { kind: "split", list: 52, roomy: true }
  if (width >= 120) return { kind: "split", list: 46, roomy: true }
  if (width >= 96) return { kind: "split", list: 40, roomy: false }
  return { kind: "tabs" }
}

/** Rows the list may use: the height less the bar, summary card, toolbar, footer and hints. */
export function workspaceListRows(height: number) {
  return Math.max(5, height - 18)
}

/** The detail column stops growing here, so a very wide terminal keeps a readable line length. */
const DETAIL_MAX_WIDTH = 124
const DETAIL_MIN = 50
const LIST_MIN = 30
const LIST_STEP = 6
/** Below this many columns the empty state draws the beaver's head, not the whole animal. */
const NARROW_PANEL = 70

type Pane = "list" | "detail"
const PANES: readonly { value: Pane; label: string }[] = [
  { value: "list", label: "Findings" },
  { value: "detail", label: "Detail" },
]

export function ReviewPanel(props: {
  controller: PanelController
  /** With the sidebar controller the panel can expand into the workspace. */
  sidebar?: SidebarController
  panel?: Partial<Pick<PanelInput, "focused" | "presentation" | "toggleFullscreen" | "close" | "width">>
}) {
  const sections = createSignal<Record<string, boolean>>({})
  const ctx = usePlugin()
  const c = props.controller
  const sectionScope = createMemo(() => `${c.scopeKey?.()}:${c.presentationState?.() === "empty" && !c.inspection?.()}`)
  createEffect(on(sectionScope, () => sections[1]({}), { defer: true }))
  let root: BoxRenderable | undefined
  // The terminal's size, not the root box's: a size handler on the root re-lays the panes out
  // mid-frame. The host reports the panel's width; its height is the terminal's.
  const terminal = () => ({ width: ctx.renderer?.width ?? 120, height: ctx.renderer?.height ?? 40 })
  const [screen, setScreen] = createSignal(terminal())
  const resize = () => setScreen(terminal())
  ctx.renderer?.on?.("resize", resize)
  onCleanup(() => ctx.renderer?.off?.("resize", resize))
  const size = () => ({ width: props.panel?.width ?? screen().width, height: screen().height })
  const focusedFinding = createMemo(() => (c.focusedFindingId ? c.focusedFindingId() : c.finding()?.id))
  const [pane, setPane] = createSignal<Pane>(focusedFinding() ? "detail" : "list")
  // Opening a finding (from the list, the chat or j / k) brings its detail forward in tabs mode.
  createEffect(on(focusedFinding, (id) => id && setPane("detail"), { defer: true }))
  createEffect(
    on(
      () => c.view(),
      (view) => view === "dispatch" && setPane("detail"),
      { defer: true },
    ),
  )
  // §10: j / k step Prev / Next, space toggles "Selected for dispatch", unless typing in any
  // text field (the steering editor, the launcher's focus input, a range ref).
  const typing = () => {
    const focused = ctx.renderer?.currentFocusedRenderable as { plainText?: unknown } | null | undefined
    return typeof focused?.plainText === "string"
  }
  // The host can focus its wrapper above root, and replacing a keyed finding can
  // clear focus. Neither case is reachable through a root-targeted keymap layer.
  // Still leave editors, workspace controls and unrelated focus owners alone.
  const detailOwnsNavigation = () => {
    if (!root) return false
    if (
      props.sidebar &&
      props.panel?.presentation === "fullscreen" &&
      workspaceLayout(size().width).kind === "tabs" &&
      pane() !== "detail"
    )
      return false
    let focused = ctx.renderer?.currentFocusedRenderable
    if (!focused || focused === root) return true
    let ancestor = root.parent
    while (ancestor) {
      if (focused === ancestor) return true
      ancestor = ancestor.parent
    }
    let insideDetail = false
    while (focused && focused !== root) {
      if (focused.id === "cb-finding-detail" || focused.id === "cb-dispatch-screen") insideDetail = true
      focused = focused.parent
    }
    return focused === root && insideDetail
  }
  const navigationEnabled = () =>
    (c.view() === "dispatch" || (c.view() === "finding" && !!c.finding())) &&
    !typing() &&
    props.panel?.focused !== false
  // Keep selection scoped to descendants; navigation's host-focus fallback must
  // not make Space consume another workspace control's activation key.
  ctx.keymap?.layer?.(() => ({
    enabled: navigationEnabled,
    target: () => root,
    commands: [
      {
        title: "Toggle selected for dispatch",
        bind: "space",
        run: () => {
          const finding = c.finding()
          if (c.view() === "finding" && finding) c.toggle(finding.id)
        },
      },
    ],
  }))
  ctx.keymap?.layer?.(() => ({
    enabled: () => navigationEnabled() && detailOwnsNavigation(),
    // Panel interactivity scopes this targetless layer. Prefer finding navigation
    // over the host's bare-arrow session bindings only while the detail owns input.
    priority: 10,
    commands: [
      { title: "Next finding", bind: "j", run: () => (detailOwnsNavigation() ? c.next() : false) },
      { title: "Previous finding", bind: "k", run: () => (detailOwnsNavigation() ? c.prev() : false) },
      { title: "Next finding", bind: "right", run: () => (detailOwnsNavigation() ? c.next() : false) },
      { title: "Previous finding", bind: "left", run: () => (detailOwnsNavigation() ? c.prev() : false) },
    ],
  }))
  const expanded = () => props.panel?.presentation === "fullscreen"
  const workspace = () => !!props.sidebar && expanded()
  // The list pane's width can be widened or narrowed from the bar (steps of LIST_STEP columns).
  const [listDelta, setListDelta] = createSignal(0)
  const layout = (): WorkspaceLayout => {
    const base = workspaceLayout(size().width)
    if (base.kind !== "split") return base
    const list = Math.min(Math.max(base.list + listDelta() * LIST_STEP, LIST_MIN), size().width - DETAIL_MIN - 6)
    return { ...base, list }
  }
  const canWiden = () =>
    layout().kind === "split" && (layout() as { list: number }).list < size().width - DETAIL_MIN - 6
  const canNarrow = () => layout().kind === "split" && (layout() as { list: number }).list > LIST_MIN
  const title = () => {
    const sidebar = props.sidebar
    if (!sidebar) return "CODE BEAVER"
    const branch = sidebar.branch() ?? "HEAD"
    const base = sidebar.base()
    return `CODE BEAVER · ${branch}${base ? ` → ${base}` : ""}`
  }
  const detail = () => (
    <>
      {c.error() ? (
        <text fg={role(ctx.theme, "high")} wrapMode="word">
          {c.error()}
        </text>
      ) : null}
      <Solid.Show
        when={
          c.view() === "dispatch" ||
          !c.presentationState ||
          c.presentationState() === "open" ||
          (c.presentationState() === "empty" && !!c.inspection?.())
        }
        fallback={
          <box flexDirection="column" flexGrow={1} minHeight={0}>
            <scrollbox flexGrow={1} minHeight={0} scrollY scrollX={false} horizontalScrollbarOptions={{ height: 0 }}>
              <BeaverStatus
                id="cb-panel-empty"
                mascot={c.display().mascot}
                compact={size().width < NARROW_PANEL}
                icon={
                  c.presentationState?.() === "failed" ? (
                    <text fg={role(ctx.theme, "high")}>!</text>
                  ) : c.presentationState?.() === "loading" || c.presentationState?.() === "running" ? (
                    <text fg={role(ctx.theme, "focus")}>◐</text>
                  ) : undefined
                }
                label={
                  c.presentationState?.() === "failed"
                    ? "Review unavailable"
                    : c.presentationState?.() === "loading"
                      ? "Loading findings"
                      : c.presentationState?.() === "running"
                        ? "Review in progress"
                        : c.review()
                          ? "No open findings"
                          : "Not reviewed yet"
                }
                message={c.presentationState?.() === "empty" ? "Retained reports remain available through Report." : ""}
              />
              {c.presentationState?.() === "empty" && (c.resolved || c.legacy) ? (
                <Toolbar
                  id="cb-empty-actions"
                  actions={[
                    ...(c.resolved
                      ? [
                          {
                            id: "cb-recently-resolved",
                            label: "All resolved findings",
                            short: "Resolved",
                            icon: "✓",
                            onPress: () => c.resolved?.(),
                          },
                        ]
                      : []),
                    ...(c.legacy
                      ? [
                          {
                            id: "cb-legacy-results",
                            label: "Former results",
                            short: "Former",
                            icon: "▤",
                            onPress: () => c.legacy?.(),
                          },
                        ]
                      : []),
                  ]}
                />
              ) : null}
            </scrollbox>
          </box>
        }
      >
        <Solid.Switch
          fallback={
            <Solid.Show
              when={c.finding()?.id}
              keyed
              fallback={
                <BeaverStatus
                  id="cb-panel-empty"
                  mascot={c.display().mascot}
                  compact={size().width < NARROW_PANEL}
                  label="Your next finding opens here"
                  message="Open the workspace to choose a finding."
                />
              }
            >
              {/* Keyed by id: refreshes of the same finding keep the steering editor (and its cursor). */}
              {(_id) => <FindingDetail controller={c} finding={c.finding()!} />}
            </Solid.Show>
          }
        >
          <Solid.Match when={c.view() === "dispatch"}>
            <DispatchSheet controller={c} />
          </Solid.Match>
          <Solid.Match when={c.view() === "report"}>
            <ReportView controller={c} />
          </Solid.Match>
        </Solid.Switch>
      </Solid.Show>
    </>
  )
  const list = (roomy: boolean) => (
    <scrollbox scrollY scrollX={false} horizontalScrollbarOptions={{ height: 0 }} minHeight={0}>
      <Sidebar
        controller={props.sidebar!}
        roomy={roomy}
        listRows={workspaceListRows(size().height)}
        embedded
        reviewList={c.view() === "report" && !!c.selectReview}
        selectedReviewId={c.selectedReviewId?.()}
        selectedViewLabel={c.viewLabel?.()}
        onSelectReview={(id) => {
          c.selectReview?.(id)
          setPane("detail")
        }}
        onDispatch={() => {
          props.sidebar!.openDispatchSheet()
          setPane("detail")
        }}
        onSummary={() => {
          setPane("detail")
          if (c.presentationState?.() === "empty" && !c.inspection?.()) c.openRetainedReport?.()
          else if (c.view() === "report") {
            const finding = c.finding() ?? c.ordered()[0]
            if (finding) c.openFinding(finding.id)
          } else props.sidebar!.openReport()
        }}
        summaryLabel={c.view() === "report" ? "Findings" : "Summary"}
        widthControls={{
          narrower: () => setListDelta((n) => n - 1),
          wider: () => setListDelta((n) => n + 1),
          canNarrow,
          canWiden,
        }}
      />
    </scrollbox>
  )
  // The host's own toggle when it supplies one; otherwise reopen this panel in the other presentation.
  const toggle = () => {
    if (typeof props.panel?.toggleFullscreen === "function") props.panel.toggleFullscreen()
    else ctx.ui.panel.open(PANEL_NAME, { presentation: expanded() ? "panel" : "fullscreen" })
  }
  const shellActions = (): ToolbarAction[] => [
    ...(c.chooseCapturedDiff
      ? [
          {
            id: "cb-panel-code",
            label: "Code",
            icon: "⌘",
            priority: 2,
            disabled: c.busy(),
            onPress: () => c.chooseCapturedDiff?.(),
          },
        ]
      : []),
    ...(!workspace() &&
    !c.showSummary &&
    (c.view() !== "report" || (c.presentationState?.() === "empty" && !c.inspection?.())) &&
    (props.sidebar?.review() || c.chooseReview)
      ? [
          {
            id: "cb-workspace-summary",
            label:
              c.presentationState?.() === "empty" && !c.inspection?.()
                ? "Report"
                : c.view() === "report"
                  ? "Findings"
                  : "Summary",
            short: "Report",
            icon: "▤",
            priority: 1,
            disabled: c.view() === "report" && !!c.inspection?.() && !c.finding() && !c.ordered().length,
            onPress: () => {
              setPane("detail")
              if (c.presentationState?.() === "empty" && !c.inspection?.()) {
                c.openRetainedReport?.()
                return
              }
              if (c.view() === "report") {
                const finding = c.finding() ?? c.ordered()[0]
                if (finding) c.openFinding(finding.id)
              } else props.sidebar!.openReport()
            },
          },
        ]
      : []),
    {
      id: "cb-panel-toggle",
      label: expanded() ? "Reduce" : "Expand",
      icon: expanded() ? "⇲" : "⇱",
      tone: "navigation" as const,
      onPress: toggle,
    },
    {
      id: "cb-panel-close",
      label: "Close",
      icon: "✕",
      tone: "navigation" as const,
      priority: 3,
      onPress: () => c.close(),
    },
  ]
  // Leave room for a recognizable title before shortening the controls.
  const shellBudget = () =>
    Math.max(1, size().width - 2 - 1 - 11)
  const shellWidth = () => fitToolbar(shellActions(), shellBudget()).width
  const host = { workspace, toggle }
  return (
    <PanelHostContext.Provider value={host}>
      <SectionStateContext.Provider value={sections}>
        <box
          id="code-beaver-v2-panel"
          ref={(node: BoxRenderable) => (root = node)}
          flexDirection="column"
          width="100%"
          height="100%"
          minHeight={0}
          paddingLeft={2}
          paddingRight={2}
          paddingTop={0}
          paddingBottom={workspace() ? 1 : 0}
        >
          <>
            <box
              id="cb-panel-shell"
              // Extend through the body's right padding so the final control reaches the edge.
              marginRight={-2}
              flexDirection="row"
              justifyContent="flex-start"
              gap={1}
              alignItems="center"
              height={3}
              flexShrink={0}
            >
              <text
                id="cb-panel-title"
                fg={role(ctx.theme, "dim")}
                wrapMode="none"
                truncate
                minWidth={0}
                flexGrow={1}
                flexShrink={1}
              >
                <b>{title()}</b>
              </text>
              <box width={shellWidth()} minWidth={0} flexShrink={0}>
                <Toolbar id="cb-shell-actions" hints={false} width={shellBudget()} actions={shellActions()} />
              </box>
            </box>
            <Rule />
            {workspace() && layout().kind === "tabs" ? (
              <box marginBottom={1} flexShrink={0}>
                <Segmented id="cb-workspace-pane" options={PANES} value={pane()} onChange={setPane} />
              </box>
            ) : null}
          </>
          <Solid.Show
            when={workspace()}
            fallback={
              <box flexGrow={1} minHeight={0}>
                {detail()}
              </box>
            }
          >
            <Solid.Switch>
              <Solid.Match when={layout().kind === "split"}>
                <box id="cb-workspace" flexDirection="row" flexGrow={1} minHeight={0}>
                  <box
                    id="cb-workspace-list"
                    width={(layout() as { list: number }).list}
                    flexShrink={0}
                    minHeight={0}
                    border={["right"]}
                    borderColor={role(ctx.theme, "line")}
                    paddingRight={1}
                  >
                    {list((layout() as { roomy: boolean }).roomy)}
                  </box>
                  <box
                    id="cb-workspace-detail"
                    flexGrow={1}
                    minWidth={0}
                    minHeight={0}
                    maxWidth={DETAIL_MAX_WIDTH}
                    paddingLeft={2}
                  >
                    {detail()}
                  </box>
                </box>
              </Solid.Match>
              <Solid.Match when={layout().kind === "tabs"}>
                <box id="cb-workspace" flexDirection="column" flexGrow={1} minHeight={0}>
                  <Solid.Show
                    when={pane() === "detail"}
                    fallback={
                      <box id="cb-workspace-list" flexGrow={1} minHeight={0}>
                        {list(false)}
                      </box>
                    }
                  >
                    <box id="cb-workspace-detail" flexGrow={1} minWidth={0} minHeight={0}>
                      {detail()}
                    </box>
                  </Solid.Show>
                </box>
              </Solid.Match>
            </Solid.Switch>
            <Rule />
            <text id="cb-workspace-keys" fg={role(ctx.theme, "dim")} wrapMode="none" truncate flexShrink={0}>
              →/j next · ←/k previous · space select for dispatch · ⇲ Reduce returns to the side panel
            </text>
          </Solid.Show>
        </box>
      </SectionStateContext.Provider>
    </PanelHostContext.Provider>
  )
}
