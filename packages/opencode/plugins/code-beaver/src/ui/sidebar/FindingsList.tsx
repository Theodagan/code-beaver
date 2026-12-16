/** @jsxImportSource @opentui/solid */
// Wireframe S1–S3: `Group: … ▾ / Select all`, a rule, then one-line rows under group headers.
import * as Solid from "solid-js"
import type { BoxRenderable } from "@opentui/core"
import { usePlugin } from "@opencode/plugin/tui"
import type { ReviewFinding, Severity } from "../../contracts/review"
import { GlyphCheckbox, Link, Rule, SEVERITY_ROLE } from "../shared/Controls.tsx"
import { role } from "../shared/kit.ts"
import { splitDir } from "../shared/file-reference.ts"
import { lineRange } from "../state/review-presentation.ts"
import {
  groupByLabel,
  groupFindings,
  leftTruncate,
  rightTruncate,
  SEVERITY_ORDER,
  statusCell,
  type FindingGroup,
} from "../state/grouping.ts"
import type { SidebarController } from "./types"

/** The list scrolls past 20 rows (headers included). */
export const LIST_MAX_ROWS = 20

export function GroupHeader(props: { group: FindingGroup; width: number }) {
  const ctx = usePlugin()
  const count = () => String(props.group.findings.length)
  const severity = () =>
    (SEVERITY_ORDER as readonly string[]).includes(props.group.key)
      ? SEVERITY_ROLE[props.group.key as Severity]
      : undefined
  const label = () => {
    const room = Math.max(1, props.width - count().length - 1)
    return props.group.path ? leftTruncate(props.group.label, room) : rightTruncate(props.group.label, room)
  }
  const parts = () => (props.group.path && !severity() ? splitDir(label()) : undefined)
  return (
    <box
      id={`cb-group-${props.group.key}`}
      flexDirection="row"
      justifyContent="space-between"
      height={1}
      flexShrink={0}
    >
      <text fg={role(ctx.theme, severity() ?? (parts() ? "text" : "dim"))} wrapMode="none">
        {severity() ? (
          <b>{label()}</b>
        ) : parts() ? (
          <>
            <span style={{ fg: role(ctx.theme, "dim") }}>{parts()!.dir}</span>
            {parts()!.base}
          </>
        ) : (
          label()
        )}
      </text>
      <text fg={role(ctx.theme, "dim")} wrapMode="none" flexShrink={0}>
        {count()}
      </text>
    </box>
  )
}

export function FindingRow(props: {
  finding: ReviewFinding
  controller: SidebarController
  width: number
  /** Workspace width: a second dim line with the id, file and lines (the §1 meta line). */
  roomy?: boolean
}) {
  const ctx = usePlugin()
  const f = () => props.finding
  const current = () => props.controller.currentId() === f().id
  const status = () => statusCell(f(), props.controller.groupBy(), props.controller.dispatchView())
  // Glyph + gap, and the status cell + gap when present; the title ends in "…".
  const title = () =>
    rightTruncate(f().title, Math.max(1, props.width - 5 - (status() ? status()!.text.length + 1 : 0)))
  const metaPath = () => leftTruncate(f().file, Math.max(8, props.width - 24))
  const metaParts = () => splitDir(metaPath())
  const metaId = () => `${f().id} · `
  return (
    <box
      id={`cb-row-${f().id}`}
      flexDirection="row"
      gap={1}
      height={props.roomy ? 2 : 1}
      flexShrink={0}
      backgroundColor={current() ? role(ctx.theme, "selected") : undefined}
    >
      <GlyphCheckbox
        id={`cb-glyph-${f().id}`}
        severity={f().severity}
        selected={props.controller.selected().has(f().id)}
        width={3}
        height={props.roomy ? 2 : 1}
        onToggle={() => props.controller.toggle(f().id)}
      />
      <box flexDirection="column" flexGrow={1} minWidth={0}>
        <box flexDirection="row" gap={1} height={1} flexShrink={0}>
          <box
            id={`cb-title-${f().id}`}
            flexGrow={1}
            minWidth={0}
            height={1}
            onMouseUp={() => props.controller.openFinding(f().id)}
          >
            <text fg={role(ctx.theme, "text")} wrapMode="none" selectable={false}>
              {current() ? <b>{title()}</b> : title()}
            </text>
          </box>
          {status() ? (
            <text
              id={`cb-status-${f().id}`}
              fg={role(ctx.theme, status()!.tone)}
              wrapMode="none"
              flexShrink={0}
              selectable={false}
            >
              {status()!.text}
            </text>
          ) : null}
        </box>
        {props.roomy ? (
          <box height={1} flexShrink={0} onMouseUp={() => props.controller.openFinding(f().id)}>
            <text fg={role(ctx.theme, "dim")} wrapMode="none" selectable={false}>
              {metaId()}
              <span style={{ fg: role(ctx.theme, "dim") }}>{metaParts().dir}</span>
              <span style={{ fg: role(ctx.theme, "text") }}>{metaParts().base}</span>
              <span style={{ fg: role(ctx.theme, "focus") }}>
                <u>{`:${lineRange(f().line)}`}</u>
              </span>
            </text>
          </box>
        ) : null}
      </box>
    </box>
  )
}

export function FindingsList(props: {
  controller: SidebarController
  width: number
  onGroupMenu: (anchor: BoxRenderable) => void
  /** Workspace: two-line rows, and a list that grows to `maxRows` before it scrolls. */
  roomy?: boolean
  maxRows?: number
}) {
  const groups = () => groupFindings(props.controller.findings(), props.controller.groupBy())
  const perRow = () => (props.roomy ? 2 : 1)
  const limit = () => props.maxRows ?? LIST_MAX_ROWS
  const rows = () => groups().reduce((sum, group) => sum + (group.label ? 1 : 0) + group.findings.length * perRow(), 0)
  let anchor: BoxRenderable | undefined
  return (
    <box id="cb-findings" flexDirection="column" flexShrink={0}>
      <box
        id="cb-toolbar"
        ref={(node: BoxRenderable) => (anchor = node)}
        flexDirection="row"
        justifyContent="space-between"
        height={1}
        flexShrink={0}
      >
        <Link
          id="cb-group-by"
          tone="dim"
          label={`Group: ${groupByLabel(props.controller.groupBy())} ▼`}
          onPress={() => anchor && props.onGroupMenu(anchor)}
        />
        <Link
          id="cb-select-all"
          label="Select all"
          onPress={() => props.controller.selectAll(props.controller.findings().map((finding) => finding.id))}
        />
      </box>
      <Rule />
      <scrollbox
        id="cb-list"
        height={Math.max(1, Math.min(limit(), rows()))}
        flexShrink={0}
        scrollY
        scrollX={false}
        viewportCulling
        horizontalScrollbarOptions={{ height: 0 }}
        verticalScrollbarOptions={{ visible: rows() > limit() }}
        contentOptions={{ flexShrink: 0 }}
      >
        <Solid.For each={groups()}>
          {(group) => (
            <>
              {group.label ? <GroupHeader group={group} width={props.width} /> : null}
              <Solid.For each={group.findings}>
                {(finding) => (
                  <FindingRow finding={finding} controller={props.controller} width={props.width} roomy={props.roomy} />
                )}
              </Solid.For>
            </>
          )}
        </Solid.For>
      </scrollbox>
    </box>
  )
}
