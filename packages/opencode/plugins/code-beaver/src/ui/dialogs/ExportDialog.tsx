/** @jsxImportSource @opentui/solid */
// "Resolved & export": one modal to browse retained reviews (active or dissolved) and findings
// (resolved by default), then export a whole review or an explicit multi-selection of findings.
import { createMemo, createSignal } from "solid-js"
import * as Solid from "solid-js"
import { usePlugin } from "@opencode/plugin/tui"
import type { FindingState, ReviewFinding } from "../../contracts/review"
import { Button, GlyphCheckbox, Link, Rule, Segmented } from "../shared/Controls.tsx"
import { role } from "../shared/kit.ts"
import { showDialog, type DialogContext } from "./show.tsx"

export type ExportTab = "reviews" | "findings"
export type ExportFilter = "resolved" | "all"

export interface ExportReviewRow {
  id: string
  name: string
  createdAt: number
  /** Dissolved (closed out or past its dissolve date) versus still listed as a review view. */
  dissolved: boolean
  dissolvedAt?: number
  open: number
  resolved: number
  total: number
  /** The review's member finding ids, for "Findings ▸". */
  findingIds: string[]
}

export interface ExportFindingRow {
  finding: Pick<ReviewFinding, "id" | "title" | "severity" | "state" | "file" | "line" | "lastFixedAt">
  /** The newest review that reported it. */
  source?: string
}

export interface ExportDialogProps {
  reviews: () => readonly ExportReviewRow[]
  findings: () => readonly ExportFindingRow[]
  initialTab?: ExportTab
  busy?: () => boolean
  /** Rows in the scrolling list before it scrolls. */
  maxRows?: number
  onExportReview: (id: string) => Promise<string | undefined>
  onExportFindings: (ids: string[]) => Promise<string | undefined>
  onOpenFinding?: (id: string) => void
  onClose: () => void
}

const STATE_LABEL: Record<FindingState, string> = {
  open: "Open",
  fixed: "Resolved",
  ignored: "Ignored",
  deferred: "Deferred",
}

const day = (at: number) => new Date(at).toISOString().slice(0, 10)

/** A review counts as resolved once it has no open members, or it was dissolved. */
export const reviewResolved = (row: ExportReviewRow) => row.dissolved || (row.total > 0 && row.open === 0)

export function reviewMeta(row: ExportReviewRow): string {
  const status = row.dissolved
    ? `Dissolved${row.dissolvedAt ? ` ${day(row.dissolvedAt)}` : ""}`
    : row.open
      ? `Active · ${row.open} open`
      : "Resolved"
  return `${status} · ${row.resolved}/${row.total} resolved · ${day(row.createdAt)}`
}

export function ExportDialog(props: ExportDialogProps) {
  const ctx = usePlugin()
  const [tab, setTab] = createSignal<ExportTab>(props.initialTab ?? "reviews")
  const [filter, setFilter] = createSignal<ExportFilter>("resolved")
  const [reviewScope, setReviewScope] = createSignal<ExportReviewRow>()
  const [selected, setSelected] = createSignal<ReadonlySet<string>>(new Set())
  const [result, setResult] = createSignal<{ tone: "ok" | "high"; text: string }>()
  const [working, setWorking] = createSignal(false)
  const busy = () => working() || !!props.busy?.()
  const maxRows = () => Math.max(4, props.maxRows ?? 16)

  const reviews = createMemo(() => props.reviews().filter((row) => filter() === "all" || reviewResolved(row)))
  const findings = createMemo(() => {
    const scope = reviewScope()
    const members = scope ? new Set(scope.findingIds) : undefined
    return props
      .findings()
      .filter((row) => (filter() === "all" ? true : row.finding.state === "fixed"))
      .filter((row) => !members || members.has(row.finding.id))
  })
  // Selection survives filter changes but only ids still retained can be exported.
  const exportable = createMemo(() => {
    const known = new Set(props.findings().map((row) => row.finding.id))
    return [...selected()].filter((id) => known.has(id))
  })

  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const selectShown = () => setSelected((current) => new Set([...current, ...findings().map((row) => row.finding.id)]))
  const clear = () => setSelected(new Set<string>())

  async function exporting(run: () => Promise<string | undefined>) {
    if (busy()) return
    setWorking(true)
    setResult(undefined)
    try {
      const path = await run()
      setResult(path ? { tone: "ok", text: `✓ Exported to ${path}` } : { tone: "high", text: "Export failed" })
    } catch (cause) {
      setResult({ tone: "high", text: cause instanceof Error ? cause.message : String(cause) })
    } finally {
      setWorking(false)
    }
  }

  /** "Findings ▸" on a review: its findings, all preselected, every state shown. */
  function reviewFindings(row: ExportReviewRow) {
    setReviewScope(row)
    setFilter("all")
    setSelected(new Set(row.findingIds))
    setTab("findings")
  }

  const listHeight = (rows: number) => Math.max(1, Math.min(rows * 2, maxRows()))

  return (
    <box
      id="cb-export-dialog"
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
      <box flexDirection="row" justifyContent="space-between" alignItems="center" height={1} flexShrink={0}>
        <text fg={role(ctx.theme, "text")} wrapMode="none">
          <b>Resolved & export</b>
        </text>
        <Link id="cb-export-close-x" tone="dim" label="✕" onPress={props.onClose} />
      </box>
      <box flexDirection="row" justifyContent="space-between" height={1} flexShrink={0} gap={2}>
        <Segmented<ExportTab>
          id="cb-export-tab"
          options={[
            { value: "reviews", label: `Reviews` },
            { value: "findings", label: `Findings` },
          ]}
          value={tab()}
          onChange={(value) => {
            setTab(value)
            if (value === "reviews") setReviewScope(undefined)
          }}
        />
        <Segmented<ExportFilter>
          id="cb-export-filter"
          options={[
            { value: "resolved", label: "Resolved" },
            { value: "all", label: "All" },
          ]}
          value={filter()}
          onChange={setFilter}
        />
      </box>
      <Rule />

      <Solid.Switch>
        <Solid.Match when={tab() === "reviews"}>
          <Solid.Show
            when={reviews().length}
            fallback={
              <text id="cb-export-reviews-empty" fg={role(ctx.theme, "dim")} wrapMode="word">
                {filter() === "resolved" ? "No resolved reviews retained on this branch." : "No retained reviews."}
              </text>
            }
          >
            <scrollbox
              id="cb-export-reviews"
              height={listHeight(reviews().length)}
              flexShrink={0}
              scrollY
              scrollX={false}
              horizontalScrollbarOptions={{ height: 0 }}
            >
              <Solid.For each={reviews()}>
                {(row) => (
                  <box
                    id={`cb-export-review-${row.id}`}
                    flexDirection="row"
                    alignItems="center"
                    height={2}
                    flexShrink={0}
                    gap={1}
                  >
                    <box flexDirection="column" flexGrow={1} minWidth={0}>
                      <text fg={role(ctx.theme, "text")} wrapMode="none" truncate>
                        <span style={{ fg: role(ctx.theme, reviewResolved(row) ? "ok" : "focus") }}>
                          {reviewResolved(row) ? "✓ " : "◐ "}
                        </span>
                        <b>{row.name}</b>
                      </text>
                      <text fg={role(ctx.theme, "dim")} wrapMode="none" truncate>
                        {reviewMeta(row)}
                      </text>
                    </box>
                    <Link
                      id={`cb-export-review-findings-${row.id}`}
                      label="Findings ▸"
                      disabled={!row.findingIds.length}
                      onPress={() => reviewFindings(row)}
                    />
                    <Link
                      id={`cb-export-review-export-${row.id}`}
                      label="Export"
                      disabled={busy()}
                      onPress={() => void exporting(() => props.onExportReview(row.id))}
                    />
                  </box>
                )}
              </Solid.For>
            </scrollbox>
          </Solid.Show>
        </Solid.Match>

        <Solid.Match when={tab() === "findings"}>
          <box flexDirection="row" justifyContent="space-between" height={1} flexShrink={0} gap={1}>
            <box flexDirection="row" gap={2} flexShrink={0}>
              <Link id="cb-export-select-all" label="Select all" disabled={!findings().length} onPress={selectShown} />
              <Link id="cb-export-clear" label="Clear" disabled={!selected().size} onPress={clear} />
            </box>
            <Solid.Show
              when={reviewScope()}
              fallback={
                <text fg={role(ctx.theme, "dim")} wrapMode="none">
                  {`${exportable().length} selected`}
                </text>
              }
            >
              <Link
                id="cb-export-scope"
                tone="dim"
                label={`${exportable().length} selected · ${reviewScope()!.name} ✕`}
                onPress={() => setReviewScope(undefined)}
              />
            </Solid.Show>
          </box>
          <Solid.Show
            when={findings().length}
            fallback={
              <text id="cb-export-findings-empty" fg={role(ctx.theme, "dim")} wrapMode="word">
                {filter() === "resolved" ? "No resolved findings retained on this branch." : "No retained findings."}
              </text>
            }
          >
            <scrollbox
              id="cb-export-findings"
              height={listHeight(findings().length)}
              flexShrink={0}
              scrollY
              scrollX={false}
              horizontalScrollbarOptions={{ height: 0 }}
            >
              <Solid.For each={findings()}>
                {(row) => (
                  <box
                    id={`cb-export-finding-${row.finding.id}`}
                    flexDirection="row"
                    alignItems="center"
                    height={2}
                    flexShrink={0}
                    gap={1}
                  >
                    <GlyphCheckbox
                      id={`cb-export-check-${row.finding.id}`}
                      severity={row.finding.severity}
                      selected={selected().has(row.finding.id)}
                      width={3}
                      onToggle={() => toggle(row.finding.id)}
                    />
                    <box flexDirection="column" flexGrow={1} minWidth={0} onMouseUp={() => toggle(row.finding.id)}>
                      <text fg={role(ctx.theme, "text")} wrapMode="none" truncate>
                        {`${row.finding.id} · ${row.finding.title}`}
                      </text>
                      <text fg={role(ctx.theme, "dim")} wrapMode="none" truncate>
                        {[
                          STATE_LABEL[row.finding.state] ?? row.finding.state,
                          row.finding.state === "fixed" && row.finding.lastFixedAt
                            ? day(row.finding.lastFixedAt)
                            : undefined,
                          `${row.finding.file}:${row.finding.line}`,
                          row.source,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </text>
                    </box>
                    {props.onOpenFinding ? (
                      <Link
                        id={`cb-export-open-${row.finding.id}`}
                        label="Open"
                        onPress={() => props.onOpenFinding?.(row.finding.id)}
                      />
                    ) : null}
                  </box>
                )}
              </Solid.For>
            </scrollbox>
          </Solid.Show>
        </Solid.Match>
      </Solid.Switch>

      <Solid.Show when={result()}>
        <text id="cb-export-result" fg={role(ctx.theme, result()!.tone)} wrapMode="word">
          {result()!.text}
        </text>
      </Solid.Show>
      <box flexDirection="row" justifyContent="flex-end" gap={1} flexShrink={0}>
        <Button id="cb-export-close" label="Close" tone="navigation" onPress={props.onClose} />
        <Solid.Show when={tab() === "findings"}>
          <Button
            id="cb-export-selected"
            primary
            icon="⇩"
            label={`Export selected (${exportable().length})`}
            disabled={busy() || !exportable().length}
            onPress={() => void exporting(() => props.onExportFindings(exportable()))}
          />
        </Solid.Show>
      </box>
      <text fg={role(ctx.theme, "dim")} wrapMode="none">
        Exports write Markdown under docs/reports/ · esc closes
      </text>
    </box>
  )
}

/** Opens the modal; resolves once it closes (Close, ✕, Esc, or Open on a finding). */
export function openExportDialog(
  ctx: DialogContext,
  input: Omit<ExportDialogProps, "onClose" | "onOpenFinding"> & { onOpenFinding?: (id: string) => void },
) {
  return showDialog<void>(ctx, (done) => (
    <ExportDialog
      {...input}
      onOpenFinding={
        input.onOpenFinding
          ? (id) => {
              done()
              input.onOpenFinding?.(id)
            }
          : undefined
      }
      onClose={() => done()}
    />
  ))
}
