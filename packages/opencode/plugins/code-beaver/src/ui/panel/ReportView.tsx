/** @jsxImportSource @opentui/solid */
// `Report ▸` (wireframe §11): a verdict card, then Summary, Steering compliance, Changes overview
// (a file tree) and Testing advice. Long prose stops after a few lines behind "Show all".
import { createMemo, createSignal } from "solid-js"
import * as Solid from "solid-js"
import type { BoxRenderable } from "@opentui/core"
import { useRenderer, type JSX } from "@opentui/solid"
import { usePlugin } from "@opencode/plugin/tui"
import type { ReportChange } from "../../contracts/review"
import { Link, Rule, SEVERITY_ROLE, SEVERITY_SHORT, SeverityBar } from "../shared/Controls.tsx"
import { role, type Role } from "../shared/kit.ts"
import { syntaxStyleFor } from "../shared/syntax-style.ts"
import { rightTruncate, SEVERITY_ORDER } from "../state/grouping.ts"
import { changeTreeRows, leadSentence, plain, treeCut, wrapWords, type TreeRow } from "../state/report-layout.ts"
import { clock, COMPLIANCE, type StoredReview } from "../state/sidebar-model.ts"
import { Section } from "./Section.tsx"
import { ReportBatchActions, ReportFindings } from "./ReportFindings.tsx"
import type { PanelController } from "./types"
import { Toolbar } from "../shared/Toolbar.tsx"
import { BeaverStatus } from "../shared/BeaverStatus.tsx"
import { Button } from "../shared/Controls.tsx"
import { createMenus, MenuOverlay } from "../shared/menu.tsx"
import { reviewName } from "../state/review-views.ts"
import { actionable, adviceItem, adviceLine } from "../../contracts/testing-advice.ts"

/** Prose stops after this many lines until "Show all". */
const CLAMP_LINES = 3
/** The collapsed Changes tree shows this many rows. */
const TREE_ROWS = 14
const DEFAULT_WIDTH = 80

/** The report sections the stored publication has, as Markdown. Missing sections are omitted. */
export function reportSections(review: StoredReview): { title: string; markdown: string }[] {
  const sections: { title: string; markdown: string }[] = []
  if (review.summary.statement?.trim()) sections.push({ title: "Summary", markdown: review.summary.statement })
  if (review.steering) {
    const status = COMPLIANCE[review.steering.status]
    sections.push({
      title: "Steering compliance",
      markdown: [
        `**${review.steering.status}** ${status?.glyph ?? ""}`.trim(),
        review.steering.note ? `\n${review.steering.note}` : "",
        review.steering.detected ? "" : "\n_No steering documents detected._",
      ].join(""),
    })
  }
  if (review.changes?.length)
    sections.push({
      title: "Changes overview",
      markdown: review.changes.map((change) => `- \`${change.file}\` — ${change.purpose}`).join("\n"),
    })
  if (review.testingAdvice?.length)
    sections.push({ title: "Testing advice", markdown: review.testingAdvice.map((advice) => `- ${adviceLine(advice)}`).join("\n") })
  return sections
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`

/** "Show all ▾" / "Show less ▴" under a clamped block. */
function ShowAll(props: { id: string; open: boolean; onToggle: () => void; children?: JSX.Element }) {
  return (
    <box flexDirection="row" justifyContent="space-between" gap={1} height={1} flexShrink={0}>
      <box flexGrow={1} minWidth={0} height={1}>
        {props.children}
      </box>
      <Link id={props.id} label={props.open ? "Show less ▴" : "Show all ▾"} onPress={props.onToggle} />
    </box>
  )
}

/** Markdown that stops after CLAMP_LINES lines until "Show all". */
function Clamped(props: { id: string; markdown: string; width: number }) {
  const ctx = usePlugin()
  const renderer = useRenderer()
  const syntax = createMemo(() => syntaxStyleFor(ctx.theme, renderer))
  const [open, setOpen] = createSignal(false)
  const long = () => wrapWords(plain(props.markdown), props.width).length > CLAMP_LINES
  return (
    <box flexDirection="column" flexShrink={0}>
      <box
        id={props.id}
        flexShrink={0}
        overflow="hidden"
        maxHeight={long() && !open() ? CLAMP_LINES : Number.MAX_SAFE_INTEGER}
      >
        <markdown streaming={false} content={props.markdown} syntaxStyle={syntax()} conceal />
      </box>
      {long() ? <ShowAll id={`${props.id}-more`} open={open()} onToggle={() => setOpen((value) => !value)} /> : null}
    </box>
  )
}

function TreeLine(props: { row: TreeRow }) {
  const ctx = usePlugin()
  const tone = (): Role => (props.row.kind === "file" ? "text" : "dim")
  return (
    <text wrapMode="none" height={1} flexShrink={0} selectable={props.row.kind === "file"}>
      <span style={{ fg: role(ctx.theme, "line") }}>{props.row.prefix}</span>
      {props.row.kind === "file" ? (
        <b>
          <span style={{ fg: role(ctx.theme, tone()) }}>{props.row.text}</span>
        </b>
      ) : (
        <span style={{ fg: role(ctx.theme, tone()) }}>{props.row.text}</span>
      )}
      {props.row.tag ? (
        <span style={{ fg: role(ctx.theme, props.row.tag === "deleted" ? "high" : "ok") }}>{`  ${props.row.tag}`}</span>
      ) : null}
    </text>
  )
}

/** Changes overview as a file tree; each change's purpose sits under its files. */
function ChangeTree(props: { changes: readonly ReportChange[]; width: number }) {
  const [open, setOpen] = createSignal(false)
  const tree = createMemo(() => changeTreeRows(props.changes, props.width))
  const cut = () => treeCut(tree().rows, TREE_ROWS)
  const shown = () => (open() ? tree().rows : tree().rows.slice(0, cut()))
  const hidden = () =>
    tree()
      .rows.slice(cut())
      .filter((row) => row.kind === "file").length
  return (
    <box id="cb-report-changes" flexDirection="column" flexShrink={0}>
      <Solid.For each={shown()}>{(row) => <TreeLine row={row} />}</Solid.For>
      {cut() < tree().rows.length ? (
        <ShowAll id="cb-report-changes-more" open={open()} onToggle={() => setOpen((value) => !value)}>
          {open() ? null : <MoreNote text={`… ${plural(hidden(), "more file")}`} />}
        </ShowAll>
      ) : null}
    </box>
  )
}

function MoreNote(props: { text: string }) {
  const ctx = usePlugin()
  return (
    <text fg={role(ctx.theme, "dim")} wrapMode="none" selectable={false}>
      {props.text}
    </text>
  )
}

/** The verdict at a glance, drawn like the sidebar's summary card. */
function VerdictCard(props: { controller: PanelController; review: StoredReview; width: number }) {
  const ctx = usePlugin()
  const c = props.controller
  const inner = () => Math.max(1, props.width - 4)
  const counts = () => props.review.summary.counts
  const compliance = () => {
    const status = props.review.steering?.status
    return status ? { status, ...COMPLIANCE[status] } : undefined
  }
  const sourceFiles = () => `${plural(props.review.changedFiles.length, "file")} changed`
  const sourceBase = () => props.review.baseRef ?? ""
  const sourceRoom = () => Math.max(4, inner() - 18)
  return (
    <box
      id="cb-report-card"
      flexDirection="column"
      border
      borderStyle="rounded"
      borderColor={role(ctx.theme, "line")}
      paddingLeft={1}
      paddingRight={1}
      paddingTop={1}
      paddingBottom={1}
      gap={1}
      flexShrink={0}
    >
      <box flexDirection="row" justifyContent="space-between" gap={1} height={1}>
        <text fg={role(ctx.theme, "dim")} wrapMode="none" minWidth={0} flexShrink={1}>
          {sourceBase()
            ? `${rightTruncate(sourceFiles(), Math.max(4, sourceRoom() - sourceBase().length - 5))} · vs `
            : rightTruncate(sourceFiles(), sourceRoom())}
          {sourceBase() ? (
            <span style={{ fg: role(ctx.theme, "focus") }}>
              {rightTruncate(sourceBase(), Math.max(4, sourceRoom() - sourceFiles().length - 5))}
            </span>
          ) : null}
        </text>
        {compliance() ? (
          <text fg={role(ctx.theme, compliance()!.tone)} wrapMode="none" flexShrink={0}>
            {`Steering ${compliance()!.glyph} ${compliance()!.status}`}
          </text>
        ) : null}
      </box>
      <SeverityBar id="cb-report-bar" counts={counts()} width={inner()} />
      <box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1} height={1} flexShrink={0}>
        <text wrapMode="none" truncate minWidth={0} flexShrink={1}>
          {SEVERITY_ORDER.flatMap((severity, index) => [
            ...(index ? [<span style={{ fg: role(ctx.theme, "dim") }}>{" · "}</span>] : []),
            <span style={{ fg: role(ctx.theme, SEVERITY_ROLE[severity]) }}>
              {`${counts()[severity]} ${SEVERITY_SHORT[severity]}`}
            </span>,
          ])}
        </text>
      </box>
    </box>
  )
}

export function ReportView(props: { controller: PanelController }) {
  const ctx = usePlugin()
  const renderer = useRenderer()
  const c = props.controller
  const syntax = createMemo(() => syntaxStyleFor(ctx.theme, renderer))
  const review = () => c.review()
  const [width, setWidth] = createSignal(DEFAULT_WIDTH)
  // The scrollbox's own scrollbar takes a column.
  const text = () => Math.max(20, width() - 1)
  const summary = () => leadSentence(review()?.summary.statement ?? "")
  const steering = () => review()?.steering
  const compliance = () => (steering() ? COMPLIANCE[steering()!.status] : undefined)
  const menus = createMenus(ctx)
  const items = () => [
    { id: undefined as string | undefined, name: "All findings" },
    { id: "misc", name: "Misc" },
    ...(c.reviews?.() ?? []).map((item) => ({ id: item.id, name: reviewName(item) })),
  ]
  const currentIndex = () =>
    Math.max(
      0,
      items().findIndex((item) => item.id === (review()?.id ?? (c.viewLabel?.() === "Misc" ? "misc" : undefined))),
    )
  const move = (step: number) => {
    const all = items()
    c.selectReview?.(all[(currentIndex() + step + all.length) % all.length]?.id)
  }
  const openReviewMenu = () => {
    const id = review()?.id
    const options = [
      { name: "All resolved findings", value: "resolved" },
      ...(c.exports ? [{ name: "Resolved & export…", value: "exports" }] : []),
      { name: "Former results", value: "legacy" },
      ...(id
        ? [
            { name: "Rename review", value: "rename" },
            { name: "Dissolve review", value: "dissolve" },
            { name: "Detailed report", value: "detail" },
            { name: "Export report…", value: "export" },
          ]
        : []),
    ]
    menus.open(
      {
        id: "cb-review-menu",
        title: "Review",
        options,
        top: 4,
        right: 0,
        width: Math.min(30, width()),
        onChoose: (value) => {
          if (review()?.id !== id) return
          if (value === "resolved") c.resolved?.()
          if (value === "exports") c.exports?.()
          if (value === "legacy") c.legacy?.()
          if (value === "rename") c.renameReview?.()
          if (value === "dissolve") c.dissolveReview?.()
          if (value === "detail") c.detailed?.()
          if (value === "export") c.exportReview?.()
        },
      },
      renderer.height - 4,
    )
  }
  return (
    <box
      id="cb-report"
      flexDirection="column"
      width="100%"
      height="100%"
      minHeight={0}
      onSizeChange={function (this: BoxRenderable) {
        if (this.width > 0) setWidth(this.width)
      }}
    >
      <Solid.Show
        when={c.selectReview}
        fallback={
          <box flexDirection="column" justifyContent="center" height={3} flexShrink={0}>
            <text fg={role(ctx.theme, "text")}>
              <b>{c.inspection?.() === "report" ? "Retained review" : "Review summary"}</b>
            </text>
            <text fg={role(ctx.theme, "dim")} wrapMode="none" truncate>
              {review() ? `REPORT · ${clock(review()!.createdAt)} · ${c.reviewerName()}` : "REPORT"}
            </text>
          </box>
        }
      >
        <box id="cb-review-carousel" flexDirection="row" alignItems="center" height={3} flexShrink={0} gap={1}>
          <Button id="cb-review-prev" label="" icon="‹" compact onPress={() => move(-1)} />
          <box
            id="cb-review-carousel-card"
            border
            borderStyle="rounded"
            borderColor={role(ctx.theme, "line")}
            flexGrow={1}
            minWidth={0}
            height={3}
            paddingLeft={1}
            paddingRight={1}
            flexDirection="row"
            alignItems="center"
            justifyContent="space-between"
          >
            <text id="cb-review-carousel-title" fg={role(ctx.theme, "text")} wrapMode="none" truncate flexShrink={1}>
              <b>{c.viewLabel?.() ?? "All findings"}</b>
            </text>
            <box flexDirection="row" gap={1} flexShrink={0}>
              <Link
                id="cb-review-findings"
                label="Findings"
                disabled={!c.ordered().length}
                onPress={() => c.showFindings?.()}
              />
              <Link id="cb-review-more" tone="dim" label="•••" onPress={openReviewMenu} />
            </box>
          </box>
          <Button id="cb-review-next" label="" icon="›" compact onPress={() => move(1)} />
        </box>
      </Solid.Show>
      <Rule />
      <scrollbox flexGrow={1} minHeight={0} scrollY scrollX={false} horizontalScrollbarOptions={{ height: 0 }}>
        <Solid.Show when={!c.selectReview}>
          <Toolbar
            id="cb-report-actions"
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
              ...(c.detailed && review()
                ? [
                    {
                      id: "cb-detailed-report",
                      label: "Detailed report",
                      short: "Report",
                      icon: "≡",
                      priority: 1,
                      onPress: () => c.detailed?.(),
                    },
                  ]
                : []),
            ]}
          />
        </Solid.Show>
        <Solid.Show
          when={review()}
          fallback={
            c.viewLabel ? (
              <box flexDirection="column" flexShrink={0}>
                <text fg={role(ctx.theme, "dim")} wrapMode="word">
                  {c.viewLabel() === "Misc"
                    ? "Findings without an active review view. Dissolving never deletes findings."
                    : "All retained findings in this checkout and branch."}
                </text>
                <ReportFindings controller={c} />
              </box>
            ) : (
              <BeaverStatus
                compact
                mascot={c.display().mascot}
                label="No retained report"
                message="Choose Review to inspect changes."
              />
            )
          }
        >
          <box flexDirection="column" flexShrink={0} paddingRight={1}>
            <Solid.Show when={c.viewLabel}>
              <text fg={role(ctx.theme, "dim")} wrapMode="word">
                Published evidence; findings below show current status. Dissolve hides this view, never its findings.
              </text>
            </Solid.Show>
            <Solid.Show when={review()?.focus}>
              <text fg={role(ctx.theme, "dim")} wrapMode="word">{`Focus: ${review()?.focus}`}</text>
            </Solid.Show>
            <VerdictCard controller={c} review={review()!} width={text()} />
            {summary().lead || summary().rest ? (
              <box id="cb-report-summary" flexDirection="column" flexShrink={0}>
                <Section id="cb-section-summary" stateKey={`${review()!.id}:summary`} title="Summary">
                  {summary().lead ? (
                    <text fg={role(ctx.theme, "text")} wrapMode="word" flexShrink={0}>
                      <b>{plain(summary().lead)}</b>
                    </text>
                  ) : null}
                  {summary().rest ? (
                    <box marginTop={1} flexShrink={0}>
                      <Clamped id="cb-report-summary-rest" markdown={summary().rest} width={text()} />
                    </box>
                  ) : null}
                </Section>
              </box>
            ) : null}
            {steering() ? (
              <box id="cb-report-steering" flexDirection="column" flexShrink={0}>
                <Section
                  id="cb-section-compliance"
                  stateKey={`${review()!.id}:compliance`}
                  title="Steering compliance"
                  meta={`${compliance()?.glyph ?? ""} ${steering()!.status}`.trim()}
                  metaTone={compliance()?.tone}
                >
                  {steering()!.note?.trim() ? (
                    <Clamped id="cb-report-steering-note" markdown={steering()!.note!} width={text()} />
                  ) : null}
                  {steering()!.detected ? null : (
                    <text fg={role(ctx.theme, "dim")} wrapMode="word">
                      No steering documents detected.
                    </text>
                  )}
                </Section>
              </box>
            ) : null}
            {review()!.changes?.length ? (
              <box flexDirection="column" flexShrink={0}>
                <Section
                  id="cb-section-changes"
                  stateKey={`${review()!.id}:changes`}
                  title="Changes overview"
                  meta={`${plural(review()!.changes!.length, "change")} · ${plural(
                    changeTreeRows(review()!.changes!, text()).files,
                    "file",
                  )}`}
                >
                  <ChangeTree changes={review()!.changes!} width={text()} />
                </Section>
              </box>
            ) : null}
            {review()!.testingAdvice?.length ? (
              <box id="cb-report-testing" flexDirection="column" flexShrink={0}>
                <Section id="cb-section-testing" stateKey={`${review()!.id}:testing`} title="Testing advice">
                  <TestingAdvice controller={c} reviewId={review()!.id} items={review()!.testingAdvice!.map(adviceItem)} syntax={syntax()} />
                </Section>
              </box>
            ) : null}
            <ReportFindings controller={c} />
          </box>
        </Solid.Show>
      </scrollbox>
      <ReportBatchActions controller={c} />
      <MenuOverlay menus={menus} />
    </box>
  )
}

/** Issue #11: actionable advice (▸) carries its command and prompt and goes to an agent, one or all. */
function TestingAdvice(props: {
  controller: PanelController
  reviewId: string
  items: ReturnType<typeof adviceItem>[]
  syntax: ReturnType<typeof syntaxStyleFor>
}) {
  const ctx = usePlugin()
  const c = props.controller
  const runnable = () => props.items.filter(actionable)
  return (
    <box flexDirection="column" flexShrink={0}>
      {runnable().length > 1 && c.dispatchAdvice ? (
        <box flexDirection="row" flexShrink={0} marginBottom={1}>
          <Button id="cb-testing-dispatch-all" label={`Dispatch all ${runnable().length}`} icon="↗" row onPress={() => c.dispatchAdvice!(props.reviewId)} />
        </box>
      ) : null}
      <Solid.For each={props.items}>
        {(item) => (
          <box flexDirection="column" flexShrink={0} marginBottom={1}>
            <box flexDirection="row" flexShrink={0}>
              <text fg={role(ctx.theme, actionable(item) ? "focus" : "dim")} wrapMode="none" flexShrink={0} selectable={false}>
                {actionable(item) ? "▸ " : "• "}
              </text>
              <box flexGrow={1} minWidth={0}>
                <markdown streaming={false} content={item.label} syntaxStyle={props.syntax} conceal />
              </box>
              {actionable(item) && c.dispatchAdvice ? (
                <Button id={`cb-testing-dispatch-${item.index}`} label="Dispatch this check" icon="↗" iconOnly row onPress={() => c.dispatchAdvice!(props.reviewId, [item.index])} />
              ) : null}
            </box>
            {item.command ? (
              <box flexDirection="row" flexShrink={0} paddingLeft={2}>
                <text fg={role(ctx.theme, "dim")}>{`$ ${item.command}`}</text>
              </box>
            ) : null}
            {item.prompt ? (
              <box flexDirection="row" flexShrink={0} paddingLeft={2}>
                <text fg={role(ctx.theme, "dim")} wrapMode="word">{item.prompt}</text>
              </box>
            ) : null}
          </box>
        )}
      </Solid.For>
    </box>
  )
}
