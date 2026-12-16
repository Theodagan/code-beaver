/** @jsxImportSource @opentui/solid */
import { createMemo, createSignal, For } from "solid-js"
import { usePlugin } from "@opencode/plugin/tui"
import type { BoxRenderable } from "@opentui/core"
import { fitToolbar, type ToolbarItem } from "../state/toolbar-layout.ts"
import { Button, type ButtonTone } from "./Controls.tsx"
import { role } from "./kit.ts"

export interface ToolbarAction extends ToolbarItem {
  id: string
  disabled?: boolean
  primary?: boolean
  tone?: ButtonTone
  bold?: boolean
  onPress(): void
}

/** Stable keyed controls; only captions/padding change as the available cell budget changes. */
export function Toolbar(props: {
  id: string
  actions: ToolbarAction[]
  width?: number
  hints?: boolean
  reserveHint?: boolean
}) {
  const ctx = usePlugin()
  const [measured, setMeasured] = createSignal(80)
  const [hint, setHint] = createSignal("")
  const layout = createMemo(() => fitToolbar(props.actions, props.width ?? measured()))
  // Key by stable ID, not by newly derived action objects: caption changes must preserve focus.
  const ids = createMemo(() => props.actions.map((action) => action.id))
  return (
    <box
      id={props.id}
      width="100%"
      flexDirection="column"
      flexShrink={0}
      minWidth={0}
      onSizeChange={function (this: BoxRenderable) {
        if (this.width > 0) setMeasured(this.width)
      }}
    >
      <box id={`${props.id}-row`} height={3} flexDirection="row" gap={layout().gap} flexShrink={0}>
        <For each={ids()}>
          {(id) => {
            const index = () => props.actions.findIndex((action) => action.id === id)
            const action = () => props.actions[index()]
            return (
              <Button
                id={id}
                icon={action().icon}
                label={layout().labels[index()] ?? ""}
                fullLabel={action().label}
                compact={layout().padding === 0}
                primary={action().primary}
                tone={action().tone}
                bold={action().bold}
                disabled={action().disabled}
                onHint={setHint}
                onPress={() => action().onPress()}
              />
            )
          }}
        </For>
      </box>
      {props.hints !== false && (props.reserveHint !== false || hint()) ? (
        <text id={`${props.id}-hint`} height={1} fg={role(ctx.theme, "dim")} wrapMode="none" truncate>
          {hint() || " "}
        </text>
      ) : null}
    </box>
  )
}
