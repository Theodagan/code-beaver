/** @jsxImportSource @opentui/solid */
import type { JSX } from "@opentui/solid"
import * as Solid from "solid-js"
import { usePlugin } from "@opencode/plugin/tui"
import type { ColorInput } from "@opentui/core"
import { role } from "./kit.ts"

export interface BeaverStatusProps {
  /** Legacy display setting retained for callers; no mascot is rendered. */
  mascot?: boolean
  /** Compact context retained for empty-state callers. */
  compact?: boolean
  label: string
  message?: string
  color?: ColorInput
  /** Glyph before the label (for example ✓). */
  mark?: string
  /** Optional state glyph, for example the failure "!". */
  icon?: JSX.Element
  /** Remedy control under the message ("Choose base…"). */
  children?: JSX.Element
  id?: string
}

// Empty-state copy is capped and every line is centred.
const MESSAGE_WIDTH = 28

/** Greedy word wrap, so each line can be centred on its own. */
export function wrapWords(text: string, width: number): string[] {
  const lines: string[] = []
  let line = ""
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line)
      line = word
    } else line = line ? `${line} ${word}` : word
  }
  if (line) lines.push(line)
  return lines
}

/**
 * Empty-state copy without mascot artwork.
 */
export function BeaverStatus(props: BeaverStatusProps) {
  const ctx = usePlugin()
  return (
    <box
      id={props.id ?? "cb-status"}
      flexDirection="column"
      flexShrink={0}
      alignItems="center"
      width="100%"
      paddingTop={1}
      paddingBottom={1}
    >
      {props.icon ?? null}
      <text fg={props.color ?? role(ctx.theme, "text")} wrapMode="word" marginTop={1}>
        <b>
          {props.mark ? `${props.mark} ` : ""}
          {props.label}
        </b>
      </text>
      <Solid.For each={wrapWords(props.message ?? "", MESSAGE_WIDTH)}>
        {(line) => (
          <text fg={role(ctx.theme, "dim")} wrapMode="none">
            {line}
          </text>
        )}
      </Solid.For>
      {props.children ? (
        <box marginTop={1} flexShrink={0}>
          {props.children}
        </box>
      ) : null}
    </box>
  )
}
