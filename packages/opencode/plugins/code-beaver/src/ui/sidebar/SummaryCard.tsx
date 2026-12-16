/** @jsxImportSource @opentui/solid */
// Wireframe S1 (summary card) and S6 (its failed state).
import { usePlugin } from "@opencode/plugin/tui"
import { createSignal, Show } from "solid-js"
import { activateOn, Button, Link } from "../shared/Controls.tsx"
import { reviewName } from "../state/review-views.ts"
import { role } from "../shared/kit.ts"
import { rightTruncate } from "../state/grouping.ts"
import { clock, COMPLIANCE } from "../state/sidebar-model.ts"
import type { SidebarController } from "./types"
import type { StoredReview } from "../state/sidebar-model.ts"
import { publicationOpenCounts, relativePublicationAge } from "../state/sidebar-model.ts"
import { TitleGraph } from "./TitleGraph.tsx"

/** Latest captured review preview; findings remain in the common pool. */
export function PublicationCard(props: {
  review: StoredReview
  controller: SidebarController
  width: number
  now: number
  index?: number
  selected?: boolean
  id?: string
  onSelect?: () => void
}) {
  const ctx = usePlugin()
  const [hint, setHint] = createSignal("")
  const counts = () =>
    publicationOpenCounts(props.review, props.controller.globalFindings?.() ?? props.controller.findings())
  /** A clean publication has no bars or counts, so its tick joins the title row. */
  const clean = () => Object.values(counts()).every((count) => count <= 0)
  const title = () => (
    <text fg={role(ctx.theme, "text")} wrapMode="none" truncate minWidth={0} flexShrink={1} flexGrow={1}>
      <b>{`${props.selected ? "▸ " : ""}${props.controller.reviews ? reviewName(props.review) : "Latest Review"}`}</b>
      {` · ${relativePublicationAge(props.review.createdAt, props.now)}`}
      {clean() ? (
        <span style={{ fg: role(ctx.theme, "ok") }}>
          {props.controller.reviews && props.review.summary.findingIds.length ? " ✓ 0 open" : " ✓"}
        </span>
      ) : null}
    </text>
  )
  return (
    <box
      id={props.id ?? (props.index ? `cb-review-${props.review.id}` : "cb-latest-review")}
      focusable={!!props.controller.openReview}
      onMouseUp={() => (props.onSelect ? props.onSelect() : props.controller.openReview?.(props.review.id))}
      onKeyDown={activateOn(() => (props.onSelect ? props.onSelect() : props.controller.openReview?.(props.review.id)))}
      flexDirection="column"
      border
      borderStyle="rounded"
      borderColor={role(ctx.theme, props.selected ? "focus" : "line")}
      backgroundColor={props.selected ? role(ctx.theme, "selected") : undefined}
      focusedBorderColor={role(ctx.theme, "focus")}
      paddingLeft={1}
      paddingRight={1}
      flexShrink={0}
    >
      <box flexDirection="row" alignItems="center" gap={1} flexShrink={0}>
        <Show when={hint()} fallback={title()}>
          <text fg={role(ctx.theme, "text")} wrapMode="none" truncate minWidth={0} flexShrink={1} flexGrow={1}>
            {hint()}
          </text>
        </Show>
        {props.controller.exportReview ? (
          <Button
            id={`cb-review-export-${props.review.id}`}
            icon="▤"
            label="Export report"
            iconOnly
            compact
            width={5}
            disabled={props.controller.busy()}
            onHint={setHint}
            onPress={() => props.controller.exportReview?.(props.review.id)}
          />
        ) : null}
        {props.controller.resolveAndDissolveReview ? (
          <Button
            id={`cb-review-resolve-dissolve-${props.review.id}`}
            icon="✓"
            label="Resolve every open finding and dissolve this review"
            fullLabel="Resolve every open finding and dissolve this review"
            tone="constructive"
            iconOnly
            compact
            width={5}
            onPress={() => props.controller.resolveAndDissolveReview!(props.review.id)}
          />
        ) : null}
      </box>
      {clean() ? null : (
        <TitleGraph
          id={props.index ? `cb-review-graph-${props.review.id}` : "cb-latest-review-graph"}
          counts={counts()}
          width={Math.max(1, props.width - 4)}
        />
      )}
    </box>
  )
}

export function SummaryCard(props: {
  controller: SidebarController
  width: number
  embedded?: boolean
  onSummary?: () => void
  summaryLabel?: string
}) {
  const ctx = usePlugin()
  const c = props.controller
  const review = () => c.review()
  const heading = () => {
    const at = review()?.createdAt
    return `Review${at ? ` ${clock(at)}` : ""} · ${c.reviewerName()}`
  }
  const inner = () => Math.max(1, props.width - 4)
  /** Branch in text, base in focus, counts in dim — the same split as file links. */
  const sourceParts = () => {
    const current = review()
    if (!current) return undefined
    const files = current.changedFiles.length
    const tail = ` · ${files} file${files === 1 ? "" : "s"}`
    const base = current.baseRef ?? c.base()
    const baseText = base ? ` → ${base}` : ""
    const room = inner() - [...tail].length - [...baseText].length
    const branch = rightTruncate(c.branch() ?? current.headRef?.slice(0, 7) ?? "HEAD", room >= 4 ? room : inner())
    if (room < 4) return { branch: rightTruncate(`${branch}${baseText}${tail}`, inner()), base: "", tail: "" }
    return { branch, base: baseText, tail }
  }
  const compliance = () => {
    const status = review()?.steering?.status
    return status ? { status, ...COMPLIANCE[status] } : undefined
  }
  return (
    <box
      id="cb-summary"
      flexDirection="column"
      border
      borderStyle="rounded"
      borderColor={role(ctx.theme, "line")}
      paddingLeft={1}
      paddingRight={1}
      flexShrink={0}
    >
      <box flexDirection="row" justifyContent="space-between" gap={1} height={1}>
        <text fg={role(ctx.theme, "text")} wrapMode="none" minWidth={0} flexShrink={1}>
          {rightTruncate(heading(), inner() - 10)}
        </text>
        {props.embedded && review() && props.onSummary ? (
          <Link id="cb-workspace-summary" label={props.summaryLabel ?? "Summary"} onPress={props.onSummary} />
        ) : null}
      </box>
      <text id="cb-summary-source" fg={role(ctx.theme, "dim")} wrapMode="none">
        {sourceParts() && sourceParts()!.tail ? (
          <>
            <span style={{ fg: role(ctx.theme, "text") }}>{sourceParts()!.branch}</span>
            <span style={{ fg: role(ctx.theme, "focus") }}>{sourceParts()!.base}</span>
            {sourceParts()!.tail}
          </>
        ) : (
          (sourceParts()?.branch ?? rightTruncate("Checkout findings · no retained review", inner()))
        )}
      </text>
      <box flexDirection="row" height={1}>
        {compliance() ? (
          <text id="cb-compliance" fg={role(ctx.theme, compliance()!.tone)} wrapMode="none" flexShrink={0}>
            {`Steering ${compliance()!.glyph}`}
          </text>
        ) : null}
      </box>
    </box>
  )
}

export function FailedCard(props: { controller: SidebarController; embedded?: boolean }) {
  const ctx = usePlugin()
  const c = props.controller
  const failure = () => c.failure() ?? { title: "Review could not start", message: "", base: false }
  return (
    <box
      id="cb-failed"
      flexDirection="column"
      border
      borderStyle="rounded"
      borderColor={role(ctx.theme, "high")}
      title={` ! ${failure().title} `}
      paddingLeft={1}
      paddingRight={1}
      flexShrink={0}
    >
      <text fg={role(ctx.theme, "text")} wrapMode="word">
        {failure().message}
      </text>
      <box flexDirection="row" alignItems="center" gap={3} flexShrink={0}>
        {failure().base ? <Button id="cb-choose-base" label="Choose base…" onPress={() => c.chooseBase()} /> : null}
        {props.embedded ? (
          <Button id="cb-retry" label="Retry" tone="constructive" onPress={() => c.retry()} />
        ) : (
          <Link id="cb-retry" label="Retry" onPress={() => c.retry()} />
        )}
      </box>
    </box>
  )
}
