/** @jsxImportSource @opentui/solid */
// Open inbox findings and retained resolutions share the same detail view.
import * as Solid from "solid-js"
import type { ReviewFinding } from "../../contracts/review"
import { usePlugin } from "@opencode/plugin/tui"
import { activateOn, SEVERITY_ROLE } from "../shared/Controls.tsx"
import { GLYPH, role, SEVERITY } from "../shared/kit.ts"
import { lineRange } from "../state/review-presentation.ts"
import { Section } from "./Section.tsx"
import type { PanelController } from "./types"
import { fileHref, filePath, splitDir } from "../shared/file-reference.ts"
import { Toolbar, type ToolbarAction } from "../shared/Toolbar.tsx"

export function ReportFindings(props: { controller: PanelController }) {
  const ctx = usePlugin()
  const c = props.controller
  const resolved = () => c.resolvedFindings?.() ?? []
  return (
    <box id="cb-report-inbox" flexDirection="column" flexShrink={0}>
      <Section
        id="cb-section-inbox"
        stateKey={`${c.review()?.id}:inbox`}
        title="Findings"
        meta={`${c.ordered().length} in inbox`}
      >
        {/* Select / Deselect all sits just above the findings list. */}
        <ReportBatchActions controller={c} above />
        <Solid.For each={c.ordered()}>{(finding) => <FindingRow controller={c} finding={finding} />}</Solid.For>
        {!c.ordered().length ? <text fg={role(ctx.theme, "dim")}>No open findings in the inbox.</text> : null}
      </Section>
      <Solid.Show when={resolved().length}>
        <Section
          id="cb-section-resolved"
          stateKey={`${c.review()?.id}:resolved`}
          title="Resolved findings"
          meta={`${resolved().length} resolved`}
        >
          <Solid.For each={resolved()}>{(finding) => <FindingRow controller={c} finding={finding} />}</Solid.For>
        </Section>
      </Solid.Show>
    </box>
  )
}

/** Resolved rows open the original evidence without becoming dispatch candidates. */
function FindingRow(props: { controller: PanelController; finding: ReviewFinding }) {
  const ctx = usePlugin()
  const c = props.controller
  const finding = props.finding
  return (
    <box
      id={`cb-report-row-${finding.id}`}
      focusable
      onMouseUp={() => c.openFinding(finding.id)}
      onKeyDown={activateOn(() => c.openFinding(finding.id))}
      flexDirection="row"
      alignItems="center"
      gap={1}
      flexShrink={0}
      marginBottom={1}
    >
      {finding.state === "fixed" ? (
        <text fg={role(ctx.theme, "ok")} width={5} flexShrink={0} selectable={false}>
          {"  ✓"}
        </text>
      ) : (
        <box
          id={`cb-report-select-${finding.id}`}
          height={3}
          width={5}
          flexShrink={0}
          border
          borderStyle="rounded"
          borderColor={role(ctx.theme, "line")}
          focusedBorderColor={role(ctx.theme, "focus")}
          justifyContent="center"
          alignItems="center"
          focusable={!c.busy() && finding.state === "open"}
          onMouseUp={(event) => {
            event.stopPropagation()
            if (!c.busy() && finding.state === "open") c.toggle(finding.id)
          }}
          onKeyDown={(event) => {
            event.stopPropagation()
            activateOn(() => {
              if (!c.busy() && finding.state === "open") c.toggle(finding.id)
            })(event)
          }}
        >
          <text fg={role(ctx.theme, "focus")} selectable={false}>
            {c.selected().has(finding.id) ? GLYPH.checked : GLYPH.unchecked}
          </text>
        </box>
      )}
      <box flexDirection="column" flexGrow={1} minWidth={0}>
        <box flexDirection="row" gap={1} height={1} flexShrink={0}>
          <text
            fg={role(ctx.theme, SEVERITY_ROLE[finding.severity])}
            wrapMode="none"
            truncate
            minWidth={0}
            flexShrink={1}
          >
            {`${SEVERITY[finding.severity]} ${finding.severity} · ${finding.id}${finding.state === "fixed" ? " · Resolved" : ""}`}
          </text>
        </box>
        <box id={`cb-report-open-${finding.id}`} flexShrink={0}>
          <text fg={role(ctx.theme, "text")} wrapMode="word">
            <b>{finding.title}</b>
          </text>
        </box>
        <text id={`cb-report-location-${finding.id}`} fg={role(ctx.theme, "dim")} wrapMode="word" flexShrink={0}>
          <a href={fileHref(filePath(c.directory(), finding.file), finding.line)}>
            <span style={{ fg: role(ctx.theme, "dim") }}>{splitDir(filePath(c.directory(), finding.file)).dir}</span>
            <span style={{ fg: role(ctx.theme, "text") }}>{splitDir(filePath(c.directory(), finding.file)).base}</span>
            <span style={{ fg: role(ctx.theme, "focus") }}>
              <u>{`:${lineRange(finding.line)}`}</u>
            </span>
          </a>
        </text>
      </box>
    </box>
  )
}

/** The list's top row keeps Select all beside the findings; the batch row sends. */
export function ReportBatchActions(props: { controller: PanelController; above?: boolean }) {
  const ctx = usePlugin()
  const c = props.controller
  const eligible = () => c.ordered().filter((finding) => finding.state === "open")
  const selectedCount = () => eligible().filter((finding) => c.selected().has(finding.id)).length
  const all = () => eligible().length > 0 && eligible().every((finding) => c.selected().has(finding.id))
  const selectAll = () => {
    const clear = all()
    for (const finding of eligible()) {
      if (c.selected().has(finding.id) === clear) c.toggle(finding.id)
    }
  }
  const selectControl: ToolbarAction = {
    id: "cb-report-select-all",
    label: all() ? "Deselect all" : "Select all",
    short: all() ? "Clear" : "All",
    icon: all() ? "☐" : "☑",
    disabled: c.busy() || !eligible().length,
    onPress: selectAll,
  }
  if (props.above)
    return (
      <Toolbar
        id="cb-report-select-row"
        hints={false}
        reserveHint={false}
        actions={[
          {
            ...selectControl,
            id: "cb-report-select-top",
            onPress: selectAll,
          },
        ]}
      />
    )
  return (
    <box
      id="cb-report-batch"
      flexDirection="column"
      flexShrink={0}
      border={["top"]}
      borderColor={role(ctx.theme, "line")}
      paddingTop={1}
    >
      <text fg={role(ctx.theme, "dim")} wrapMode="word" flexShrink={0}>
        {`${selectedCount()} selected`}
      </text>
      <Toolbar
        id="cb-report-batch-actions"
        actions={[
          selectControl,
          {
            id: "cb-report-dispatch",
            label: `Dispatch (${selectedCount()})`,
            short: "Dispatch",
            icon: "➜",
            tone: "constructive" as const,
            bold: true,
            primary: true,
            priority: 2,
            disabled: c.busy() || !selectedCount(),
            onPress: () => c.openDispatchSheet(),
          },
          ...(c.batchTriage
            ? [
                {
                  id: "cb-report-triage",
                  label: "Ignore / Document…",
                  short: "Triage…",
                  icon: "⋯",
                  disabled: c.busy() || !selectedCount(),
                  onPress: () => c.batchTriage?.(),
                },
              ]
            : []),
        ]}
      />
    </box>
  )
}
