/** @jsxImportSource @opentui/solid */
// Wireframe §7: Ignore / Document for later, a modal with an optional reason <textarea>.
import type { TextareaRenderable } from "@opentui/core"
import { usePlugin } from "@opencode/plugin/tui"
import * as Solid from "solid-js"
import { role } from "../shared/kit.ts"
import { Button } from "../shared/Controls.tsx"
import { showDialog, type DialogContext } from "./show.tsx"

export interface ReasonDialogProps {
  id: string
  title: string
  lines: string[]
  placeholder: string
  confirm: string
  /** Destructive confirms (Ignore) read high instead of hot. */
  destructive?: boolean
  onConfirm: (text: string) => void
  onCancel: () => void
}

export function ReasonDialog(props: ReasonDialogProps) {
  const ctx = usePlugin()
  let area: TextareaRenderable | undefined
  return (
    <box
      id={props.id}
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
      <text fg={role(ctx.theme, "text")} wrapMode="word">
        <b>{props.title}</b>
      </text>
      <Solid.For each={props.lines}>
        {(line) => (
          <text fg={role(ctx.theme, "text")} wrapMode="word">
            {line}
          </text>
        )}
      </Solid.For>
      <box
        border
        borderStyle="rounded"
        borderColor={role(ctx.theme, "line")}
        focusedBorderColor={role(ctx.theme, "focus")}
        paddingLeft={1}
        paddingRight={1}
        flexShrink={0}
        onMouseDown={() => area?.focus()}
      >
        <textarea
          id={`${props.id}-text`}
          ref={(node: TextareaRenderable) => (area = node)}
          focused
          minHeight={3}
          maxHeight={6}
          placeholder={props.placeholder}
          focusedBackgroundColor={role(ctx.theme, "soft")}
        />
      </box>
      <box flexDirection="row" justifyContent="flex-end" gap={1} flexShrink={0}>
        <Button id={`${props.id}-cancel`} label="Cancel" tone="navigation" onPress={props.onCancel} />
        <Button
          id={`${props.id}-confirm`}
          primary={!props.destructive}
          tone={props.destructive ? "destructive" : undefined}
          label={props.confirm}
          onPress={() => props.onConfirm(area?.plainText ?? "")}
        />
      </box>
    </box>
  )
}

/** Resolves to the (possibly empty) reason, or undefined when cancelled. */
export function askReason(ctx: DialogContext, input: Omit<ReasonDialogProps, "onConfirm" | "onCancel">) {
  return showDialog<string>(ctx, (done) => (
    <ReasonDialog {...input} onConfirm={(text) => done(text)} onCancel={() => done(undefined)} />
  ))
}

export function askIgnore(ctx: DialogContext, findingId: string) {
  return askReason(ctx, {
    id: "cb-ignore-dialog",
    title: `Ignore ${findingId}?`,
    lines: ["Hides it from the inbox. It isn't marked fixed.", "Restore it any time from •••."],
    placeholder: "Reason (optional)",
    confirm: "Ignore",
    destructive: true,
  })
}

export function askDocument(ctx: DialogContext, findingId: string) {
  return askReason(ctx, {
    id: "cb-document-dialog",
    title: `Document ${findingId} for later?`,
    lines: [
      "Writes a deferred issue to docs/issues/ (deferred_issue_write).",
      "It leaves the inbox as deferred, not fixed.",
    ],
    placeholder: "Note (optional)",
    confirm: "Document",
  })
}
