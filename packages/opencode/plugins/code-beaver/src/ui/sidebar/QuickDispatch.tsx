/** @jsxImportSource @opentui/solid */
// Wireframe S2: `N selected · M steered · Clear`, the Plan│Task mode segmented control and Dispatch ▸.
import { usePlugin } from "@opencode/plugin/tui"
import type { DispatchTarget } from "../../contracts/review"
import { Button, Link, Segmented } from "../shared/Controls.tsx"
import { role } from "../shared/kit.ts"
import { isSteered } from "../state/grouping.ts"
import type { SidebarController } from "./types"
import { Toolbar } from "../shared/Toolbar.tsx"

/** The two dispatch modes, labelled with the resolved agent each one runs as. */
const targets = (c: { targetNames(): Record<DispatchTarget, string> }) =>
  [
    { value: "interactive", label: c.targetNames().interactive },
    { value: "task", label: c.targetNames().task },
  ] as readonly { value: DispatchTarget; label: string }[]

export function QuickDispatch(props: { controller: SidebarController; embedded?: boolean; onDispatch?: () => void }) {
  const ctx = usePlugin()
  const c = props.controller
  const openDispatch = () => (props.onDispatch ? props.onDispatch() : c.openDispatchSheet())
  const selected = () => c.findings().filter((finding) => c.selected().has(finding.id))
  const steered = () => selected().filter(isSteered).length
  return (
    <box id="cb-quick-dispatch" flexDirection="column" flexShrink={0}>
      <box flexDirection="row" justifyContent="space-between" height={1} flexShrink={0}>
        <text fg={role(ctx.theme, "text")} wrapMode="none">
          {`${selected().length} selected · ${steered()} steered`}
        </text>
        <Link id="cb-clear" tone="high" label="Clear" onPress={() => c.clear()} />
      </box>
      <box flexDirection="row" justifyContent="space-between" alignItems="flex-start" flexShrink={0}>
        <box flexDirection="column" paddingLeft={1} flexShrink={1} minWidth={0}>
          <Segmented id="cb-target" options={targets(c)} value={c.target()} onChange={(target) => c.setTarget(target)} />
          {props.embedded ? null : <Link id="cb-review-in-panel" label="Review in panel ▸" onPress={openDispatch} />}
        </box>
        {props.embedded ? null : (
          <Button id="cb-dispatch" primary label="Dispatch ▸" disabled={c.busy()} onPress={openDispatch} />
        )}
      </box>
      {props.embedded ? (
        <Toolbar
          id="cb-quick-actions"
          actions={[
            {
              id: "cb-review-in-panel",
              label: "Review selection",
              short: "Review",
              icon: "▤",
              tone: "navigation" as const,
              onPress: openDispatch,
            },
            {
              id: "cb-dispatch",
              label: "Dispatch",
              icon: "➜",
              priority: 2,
              primary: true,
              disabled: c.busy(),
              onPress: openDispatch,
            },
          ]}
        />
      ) : null}
    </box>
  )
}
