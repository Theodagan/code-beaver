/** @jsxImportSource @opentui/solid */
import type { JSX } from "@opentui/solid"
import * as Solid from "solid-js"
import { usePlugin } from "@opencode/plugin/tui"
import type { ColorInput } from "@opentui/core"
import { role } from "./kit.ts"
import { plain } from "./beaver/Beaver.tsx"
import { HEAD, renderSprite } from "./beaver/sprites.ts"

export interface BeaverStatusProps {
  /** The "Pixel beaver" display setting: draws the head above roomy empty states. */
  mascot?: boolean
  /** Sidebar and narrow panels: copy only. */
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

const SPRITE = renderSprite(HEAD)

function Sprite() {
  return (
    <box id="cb-beaver" flexDirection="column" flexShrink={0}>
      {SPRITE.map((row) => (
        <box flexDirection="row" height={1}>
          {row.map((cell) => (
            <text fg={cell.fg} bg={cell.bg} wrapMode="none" selectable={false}>
              {cell.char}
            </text>
          ))}
        </box>
      ))}
    </box>
  )
}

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
 * Empty-state copy, with the beaver's head where there is room for it.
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
      {props.mascot && !props.compact && !props.icon && !plain() ? <Sprite /> : null}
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
