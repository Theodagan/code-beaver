/** @jsxImportSource @opentui/solid */
// Wireframe S: the sidebar's three jobs: Summary, Launcher (with its Running state) and
// Quick dispatch over Summary; Failed is the summary card's error state.
import { createSignal, onMount, onCleanup } from "solid-js"
import * as Solid from "solid-js"
import type { BoxRenderable } from "@opentui/core"
import { usePlugin } from "@opencode/plugin/tui"
import { Button, Link, Rule, activateOn } from "../shared/Controls.tsx"
import { Toolbar } from "../shared/Toolbar.tsx"
import { BeaverStatus } from "../shared/BeaverStatus.tsx"
import { TitleGraph } from "./TitleGraph.tsx"
import { role, SEVERITY_FILLED, type Role } from "../shared/kit.ts"
import { createMenus, menuHeight, MenuOverlay, type MenuPresentation, type MenuRequest } from "../shared/menu.tsx"
import { LAUNCH_SCOPES, type LaunchScope } from "../state/sidebar-model.ts"
import { GROUP_BY_OPTIONS, type GroupBy } from "../state/grouping.ts"
import { FindingsList } from "./FindingsList.tsx"
import { LauncherCard, RunningCard } from "./LauncherCard.tsx"
import { QuickDispatch } from "./QuickDispatch.tsx"
import { FailedCard, SummaryCard, PublicationCard } from "./SummaryCard.tsx"
import type { MoreChoice, SidebarController } from "./types"

const DEFAULT_WIDTH = 40

/** Loading copy is distinct from the idle empty-state beaver. */
function Note(props: { id: string; mark?: string; label: string; message?: string }) {
  const ctx = usePlugin()
  return (
    <box
      id={props.id}
      flexDirection="column"
      alignItems="center"
      flexShrink={0}
      width="100%"
      paddingTop={1}
      paddingBottom={1}
    >
      <text fg={role(ctx.theme, "text")} wrapMode="word">
        <b>{props.mark ? `${props.mark} ${props.label}` : props.label}</b>
      </text>
      {props.message ? (
        <text fg={role(ctx.theme, "dim")} wrapMode="word">
          {props.message}
        </text>
      ) : null}
    </box>
  )
}
const MORE_WIDTH = 30
const GROUP_WIDTH = 22

export function Sidebar(props: {
  controller: SidebarController
  menus?: MenuPresentation
  /** Workspace: two-line rows and a list that grows to `listRows` before it scrolls. */
  roomy?: boolean
  listRows?: number
  /** Inside the workspace the sidebar is the panel's left half: a plain title, no collapse toggle. */
  embedded?: boolean
  reviewList?: boolean
  selectedReviewId?: string
  selectedViewLabel?: string
  onSelectReview?: (id?: string) => void
  onSummary?: () => void
  onDispatch?: () => void
  summaryLabel?: string
  /** Workspace: − / + next to the title, resizing the list pane. */
  widthControls?: { narrower: () => void; wider: () => void; canNarrow: () => boolean; canWiden: () => boolean }
}) {
  const ctx = usePlugin()
  const c = props.controller
  const Navigation = props.embedded ? Button : Link
  // Expansion is client-local for the mounted session, as before.
  const [expanded, setExpanded] = createSignal(true)
  const [width, setWidth] = createSignal(DEFAULT_WIDTH)
  const [now, setNow] = createSignal(Date.now())
  let ageTimer: ReturnType<typeof setTimeout> | undefined
  onMount(() => {
    if (props.embedded) return
    const tick = () => {
      setNow(Date.now())
      ageTimer = setTimeout(tick, 60_000 - (Date.now() % 60_000))
      ageTimer.unref?.()
    }
    tick()
  })
  onCleanup(() => clearTimeout(ageTimer))
  const publication = () => {
    const latest = c.review()
    return latest && latest.expiresAt > now() ? latest : undefined
  }
  const hasCards = () => (c.reviews ? c.reviews().length > 0 : !!publication())
  const publications = () => (c.reviews ? c.reviews().slice(0, 3) : publication() ? [publication()!] : [])
  const menus = createMenus(ctx, () => props.menus ?? "overlay")
  let root: BoxRenderable | undefined

  // A short section (the launcher) grows to hold the dropdown rather than turning it into a dialog.
  const [reserve, setReserve] = createSignal(0)

  /** The dropdown under its anchor; the section makes room for it. `presentation: "dialog"` still forces the dialog. */
  function open<T>(request: Omit<MenuRequest<T>, "top"> & { anchor?: BoxRenderable }) {
    const top = request.anchor && root ? request.anchor.y - root.y + 1 : 1
    const { anchor: _anchor, ...rest } = request
    setReserve(top + menuHeight(rest))
    return menus.open({ ...rest, top })
  }

  function openMore() {
    const options: { name: string; value: MoreChoice }[] = [
      { name: "Open workspace ↗", value: "workspace" },
      ...(c.review() ? [{ name: "Export report…", value: "export" as const }] : []),
      { name: "Resolved & export…", value: "exports" },
      { name: `Restore ignored (${c.ignoredCount()})`, value: "restore" },
      { name: "Settings…", value: "settings" },
    ]
    open<MoreChoice>({
      id: "cb-more-menu",
      title: "Code Beaver",
      options,
      right: 0,
      width: MORE_WIDTH,
      onChoose: (choice) => c.more(choice),
    })
  }

  function openGroupMenu(anchor: BoxRenderable) {
    open<GroupBy>({
      id: "cb-group-menu",
      title: "Group by",
      options: GROUP_BY_OPTIONS.map((option) => ({ name: option.name, value: option.value })),
      current: c.groupBy(),
      anchor,
      left: 0,
      width: GROUP_WIDTH,
      onChoose: (by) => c.setGroupBy(by),
    })
  }

  function openScopeMenu(anchor: BoxRenderable) {
    open<LaunchScope>({
      id: "cb-scope-menu-overlay",
      title: "Scope",
      options: LAUNCH_SCOPES.map((scope) => ({
        name: scope.label,
        description: scope.description,
        value: scope.value,
      })),
      current: c.launcher.scope(),
      anchor,
      left: 0,
      width: 30,
      onChoose: (scope) => c.launcher.setScope(scope),
    })
  }

  /** The header's status badge: what the sidebar would say at a glance, even collapsed. */
  const badge = (): { text: string; tone: Role } => {
    const mode = c.mode()
    if (mode === "running") return { text: "◐ Reviewing", tone: "focus" }
    if (mode === "failed") return { text: "! Failed", tone: "high" }
    if (mode === "loading") return { text: "…", tone: "dim" }
    const counts = c.counts()
    if (mode === "summary" || c.hasResults()) {
      if (!counts.High && !counts.Medium && !counts.Low) return { text: "✓ Clean", tone: "ok" }
      const text = [
        counts.High ? `${counts.High}${SEVERITY_FILLED.High}` : "",
        counts.Medium ? `${counts.Medium}${SEVERITY_FILLED.Medium}` : "",
        counts.Low ? `${counts.Low}${SEVERITY_FILLED.Low}` : "",
      ]
        .filter(Boolean)
        .join(" ")
      return { text, tone: counts.High ? "high" : counts.Medium ? "medium" : "low" }
    }
    return { text: "", tone: "dim" }
  }

  const listed = () => c.findings().length > 0
  const mode = () => c.mode()

  // Control flow keeps each part mounted while unrelated state changes (selection must
  // not remount the list and lose its scroll position).
  const summary = () =>
    props.embedded ? (
      <box flexDirection="column" flexShrink={0}>
        <Solid.Show
          when={mode() === "failed" && c.failure()}
          fallback={
            <SummaryCard
              controller={c}
              width={width()}
              embedded={props.embedded}
              onSummary={props.onSummary}
              summaryLabel={props.summaryLabel}
            />
          }
        >
          <FailedCard controller={c} embedded={props.embedded} />
        </Solid.Show>
        <Solid.Show when={listed() || c.hasResults()}>
          {props.embedded ? (
            <Solid.Show
              when={listed()}
              fallback={<Note id="cb-clean" mark="✓" label="No open findings" message="Completed for this snapshot." />}
            >
              <FindingsList
                controller={c}
                width={width()}
                onGroupMenu={openGroupMenu}
                roomy={props.roomy}
                maxRows={props.listRows}
              />
            </Solid.Show>
          ) : null}
        </Solid.Show>
        <Solid.Show when={c.hasResults() || listed()}>
          <Rule />
        </Solid.Show>
        <Solid.Switch>
          <Solid.Match when={c.selected().size > 0}>
            <QuickDispatch controller={c} embedded={props.embedded} onDispatch={props.onDispatch} />
          </Solid.Match>
          <Solid.Match when={c.confirmation()}>
            <Note id="cb-sent" mark="✓" label={c.confirmation() ?? ""} />
          </Solid.Match>
          <Solid.Match when={props.embedded && c.hasResults()}>
            <box
              id="cb-footer"
              flexDirection="row"
              flexWrap="wrap"
              justifyContent="space-between"
              gap={1}
              flexShrink={0}
            >
              <Navigation id="cb-new-review" label="New review ▸" onPress={() => c.showLauncher()} />
              <Navigation id="cb-open-report" label="Report ▸" disabled={!c.review()} onPress={() => c.openReport()} />
            </box>
          </Solid.Match>
        </Solid.Switch>
      </box>
    ) : null

  return (
    <box
      id="cb-sidebar"
      ref={(node: BoxRenderable) => (root = node)}
      flexDirection="column"
      width="100%"
      flexShrink={0}
      minHeight={menus.active() ? reserve() : undefined}
      onSizeChange={function (this: BoxRenderable) {
        if (this.width > 0) setWidth(this.width)
      }}
    >
      <box
        id="cb-header"
        flexDirection="row"
        justifyContent="space-between"
        alignItems="center"
        gap={1}
        height={props.embedded ? 3 : 1}
        flexShrink={0}
      >
        <box flexGrow={1} minWidth={0}>
          {props.embedded ? (
            <box flexDirection="row" alignItems="center" gap={1} height={1}>
              <text fg={role(ctx.theme, "text")} wrapMode="none" selectable={false} truncate flexShrink={1}>
                <b>Code Beaver</b>
                <span style={{ fg: role(ctx.theme, badge().tone) }}>{badge().text ? `  ${badge().text}` : ""}</span>
              </text>
            </box>
          ) : (
            <box
              id="cb-sidebar-toggle"
              height={1}
              flexDirection="row"
              alignItems="center"
              gap={1}
              focusable
              onMouseUp={() => {
                menus.close()
                setExpanded((value) => !value)
              }}
              onKeyDown={activateOn(() => {
                menus.close()
                setExpanded((value) => !value)
              })}
            >
              <text fg={role(ctx.theme, "text")} wrapMode="none" truncate flexShrink={1}>
                <b>{`${expanded() ? "▼" : "▶"} Code Beaver`}</b>
              </text>
            </box>
          )}
        </box>
        {props.widthControls ? (
          <box flexDirection="row" gap={1} flexShrink={0}>
            <Button
              id="cb-workspace-narrower"
              compact
              iconOnly
              width={5}
              icon="−"
              label="Narrower"
              disabled={!props.widthControls.canNarrow()}
              onPress={() => props.widthControls!.narrower()}
            />
            <Button
              id="cb-workspace-wider"
              compact
              iconOnly
              width={5}
              icon="+"
              label="Wider"
              disabled={!props.widthControls.canWiden()}
              onPress={() => props.widthControls!.wider()}
            />
          </box>
        ) : null}
        {props.embedded ? null : !listed() && (mode() === "running" || mode() === "failed" || mode() === "loading") ? (
          <text fg={role(ctx.theme, badge().tone)} wrapMode="none">
            {mode() === "running" ? "◐" : mode() === "failed" ? "!" : "…"}
          </text>
        ) : (
          <box
            id="cb-open-all-findings"
            focusable={!!c.openAllFindings}
            onMouseUp={() => c.openAllFindings?.()}
            onKeyDown={activateOn(() => c.openAllFindings?.())}
          >
            <TitleGraph counts={c.counts()} width={Math.max(1, width() - 19)} />
          </box>
        )}
        <Link id="cb-more" tone="dim" label="•••" onPress={openMore} />
      </box>
      <Solid.Show when={expanded()}>
        {props.embedded ? null : (
          <Toolbar
            id="cb-sidebar-actions"
            reserveHint={false}
            actions={[
              { id: "cb-open-panel", label: "Panel", icon: "◨", priority: 3, onPress: () => c.openPanel() },
              {
                id: "cb-new-review",
                label: c.hasResults() ? "New review" : "Review",
                short: "Review",
                icon: "↻",
                priority: 2,
                onPress: () => c.showLauncher(),
              },
              ...(c.chooseCapturedDiff
                ? [
                    {
                      id: "cb-sidebar-code",
                      label: "Code",
                      icon: "⌘",
                      priority: 1,
                      disabled: c.busy(),
                      onPress: () => c.chooseCapturedDiff?.(),
                    },
                  ]
                : []),
            ]}
          />
        )}
        <Solid.Show when={c.openResolvedFindings && (c.resolvedCount?.() ?? 0) > 0}>
          <Link
            id="cb-sidebar-resolved"
            label={`Resolved findings (${c.resolvedCount?.() ?? 0})`}
            onPress={() => c.openResolvedFindings?.()}
          />
        </Solid.Show>
        {props.embedded ? <box height={1} flexShrink={0} /> : null}
        <Solid.Show when={!props.embedded && publications().length > 0}>
          {/* The review card follows the action row directly; no separator row. */}
          <Solid.For each={publications()}>
            {(review, index) => (
              <PublicationCard review={review} index={index()} controller={c} width={width()} now={now()} />
            )}
          </Solid.For>
        </Solid.Show>
        <Solid.Switch fallback={summary()}>
          <Solid.Match when={props.embedded && props.reviewList}>
            <box id="cb-workspace-reviews" flexDirection="column" flexShrink={0}>
              <Link
                id="cb-workspace-all-findings"
                label={`${props.selectedViewLabel === "All findings" ? "▸ " : "  "}All findings`}
                onPress={() => props.onSelectReview?.()}
              />
              <Link
                id="cb-workspace-misc"
                label={`${props.selectedViewLabel === "Misc" ? "▸ " : "  "}Misc`}
                onPress={() => props.onSelectReview?.("misc")}
              />
              <Solid.For each={c.reviews?.() ?? []}>
                {(review) => (
                  <PublicationCard
                    id={`cb-workspace-review-${review.id}`}
                    review={review}
                    controller={c}
                    width={width()}
                    now={now()}
                    selected={props.selectedReviewId === review.id}
                    onSelect={() => props.onSelectReview?.(review.id)}
                  />
                )}
              </Solid.For>
            </box>
          </Solid.Match>
          <Solid.Match when={mode() === "loading"}>
            <Note id="cb-loading" label="Loading workspace" message="Reading retained review records…" />
          </Solid.Match>
          <Solid.Match when={mode() === "launcher"}>
            <LauncherCard
              controller={c}
              width={width()}
              onScopeMenu={openScopeMenu}
              onMore={openMore}
              embedded={props.embedded}
            />
          </Solid.Match>
          <Solid.Match when={mode() === "running"}>
            <RunningCard controller={c} width={width()} embedded={props.embedded} />
          </Solid.Match>
          <Solid.Match when={!props.embedded && mode() === "failed"}>
            <FailedCard controller={c} />
          </Solid.Match>
          <Solid.Match when={mode() === "empty"}>
            {props.embedded ? (
              <>
                {c.review() ? (
                  <SummaryCard
                    controller={c}
                    width={width()}
                    embedded
                    onSummary={props.onSummary}
                    summaryLabel={props.summaryLabel}
                  />
                ) : null}
                <Note id="cb-sidebar-empty" label={c.review() ? "No open findings" : "Not reviewed yet"} />
              </>
            ) : hasCards() ? null : (
              <BeaverStatus
                id="cb-sidebar-empty"
                compact
                mascot={c.display().mascot}
                label={c.review() ? "No open findings" : "Not reviewed yet"}
                message="Choose Review to inspect changes."
              />
            )}
          </Solid.Match>
        </Solid.Switch>
      </Solid.Show>
      <MenuOverlay menus={menus} />
    </box>
  )
}
