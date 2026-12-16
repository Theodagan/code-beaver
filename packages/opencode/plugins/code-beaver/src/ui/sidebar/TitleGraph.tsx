/** @jsxImportSource @opentui/solid */
import { usePlugin } from "@opencode/plugin/tui"
import type { Severity } from "../../contracts/review"
import { barWidths, SEVERITY_ORDER } from "../state/grouping.ts"
import { SEVERITY_ROLE } from "../shared/Controls.tsx"
import { role, SEVERITY_FILLED } from "../shared/kit.ts"
import { cells } from "../state/toolbar-layout.ts"

export function TitleGraph(props: { id?: string; counts: Record<Severity, number>; width: number }) {
  const ctx = usePlugin()
  const visible = () => SEVERITY_ORDER.filter((severity) => props.counts[severity] > 0)
  const legend = () =>
    visible()
      .map((severity) => `${props.counts[severity]}${SEVERITY_FILLED[severity]}`)
      .join(" ")
  const showCounts = () => cells(legend()) + 2 <= props.width
  const bars = () =>
    barWidths(props.counts, Math.max(1, Math.min(8, props.width - (showCounts() ? cells(legend()) + 1 : 0))))
  return (
    <text id={props.id ?? "cb-title-graph"} height={1} wrapMode="none" flexShrink={0} selectable={false}>
      {visible().length ? (
        <>
          {SEVERITY_ORDER.map((severity) => (
            <span style={{ fg: role(ctx.theme, SEVERITY_ROLE[severity]) }}>{"█".repeat(bars()[severity])}</span>
          ))}
          {showCounts() ? (
            <>
              {" "}
              {visible().map((severity, i) => (
                <span
                  style={{ fg: role(ctx.theme, SEVERITY_ROLE[severity]) }}
                >{`${i ? " " : ""}${props.counts[severity]}${SEVERITY_FILLED[severity]}`}</span>
              ))}
            </>
          ) : null}
        </>
      ) : (
        <span style={{ fg: role(ctx.theme, "ok") }}>✓</span>
      )}
    </text>
  )
}
