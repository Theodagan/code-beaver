/** @jsxImportSource @opentui/solid */
// Wireframe §0.2: the shared primitives every Code Beaver surface is built from.
import type { JSX } from "@opentui/solid"
import type { KeyEvent, MouseEvent, SelectRenderable } from "@opentui/core"
import { usePlugin } from "@opencode/plugin/tui"
import * as Solid from "solid-js"
import type { Severity } from "../../contracts/review"
import { role, SEVERITY_FILLED, SEVERITY_HOLLOW, type Role } from "./kit.ts"
import { headingColor } from "./syntax-style.ts"
import type { BoxRenderable } from "@opentui/core"
import { barWidths, SEVERITY_ORDER } from "../state/grouping.ts"
import { buttonCaption } from "../state/toolbar-layout.ts"

export const SEVERITY_ROLE: Record<Severity, Role> = { High: "high", Medium: "medium", Low: "low" }
export const SEVERITY_SHORT: Record<Severity, string> = { High: "High", Medium: "Med", Low: "Low" }

const ACTIVATE = new Set(["return", "enter", "space"])

/** Return/Enter/Space activate a focused control, as the kit's buttons do. */
export function activateOn(onPress: () => void) {
  return (key: KeyEvent) => {
    if (!ACTIVATE.has(key.name)) return
    key.preventDefault()
    key.stopPropagation()
    onPress()
  }
}

/** Outlined, 3 rows. Primary = hot fill with its outline at rest; the outline gives way to the fill on focus. */
export type ButtonTone = "neutral" | "destructive" | "constructive" | "navigation"
export function Button(props: {
  id?: string
  label: string
  icon?: string
  primary?: boolean
  tone?: ButtonTone
  disabled?: boolean
  grow?: boolean
  compact?: boolean
  /** Render only the icon (for 3x3 square buttons); the label stays the accessible name. */
  iconOnly?: boolean
  /** Fixed outer width (columns), e.g. 5 for square-ish icon buttons. */
  width?: number
  /** One-row inline control (no border, height 1) for headers and filepath rows. */
  row?: boolean
  /** Bold label text independent of the primary hot fill. */
  bold?: boolean
  onHint?: (label: string) => void
  fullLabel?: string
  onPress: () => void
}) {
  const ctx = usePlugin()
  const press = () => {
    if (!props.disabled) props.onPress()
  }
  const tone = () => (props.primary ? "neutral" : (props.tone ?? "neutral"))
  const borderTone = () =>
    props.row || props.disabled
      ? "line"
      : props.primary && !props.disabled
        ? "onHot"
        : tone() === "destructive" && !props.disabled
          ? "high"
          : "line"
  const labelTone = () =>
    props.primary && !props.disabled
      ? "onHot"
      : props.disabled
        ? "dim"
        : tone() === "destructive"
          ? "high"
          : tone() === "constructive"
            ? "ok"
            : tone() === "navigation"
              ? "dim"
              : "text"
  const iconTone = () =>
    props.primary && !props.disabled
      ? "onHot"
      : props.disabled
        ? "dim"
        : tone() === "destructive"
          ? "high"
          : tone() === "constructive"
            ? "ok"
            : tone() === "navigation"
              ? "dim"
              : "text"
  const caption = () => buttonCaption(props.icon ?? actionIcon(props.label), props.label)
  const icon = () => props.icon ?? actionIcon(props.label)
  const boxed = () => !props.row
  return (
    <box
      id={props.id}
      ref={(node: BoxRenderable) => {
        const focus = () => props.onHint?.(props.fullLabel ?? props.label)
        const blur = () => props.onHint?.("")
        node.on("focused", focus)
        node.on("blurred", blur)
        Solid.onCleanup(() => {
          node.off("focused", focus)
          node.off("blurred", blur)
        })
      }}
      focusable={!props.disabled}
      {...(props.row ? {} : { border: true as const, borderStyle: "rounded" as const })}
      paddingLeft={props.row ? 0 : props.compact ? 0 : 1}
      paddingRight={props.row ? 0 : props.compact ? 0 : 1}
      height={props.row ? 1 : 3}
      {...(props.width ? { width: props.width } : {})}
      flexShrink={0}
      alignItems="center"
      justifyContent={props.row ? "flex-end" : "center"}
      flexGrow={props.grow ? 1 : 0}
      borderColor={props.row ? undefined : role(ctx.theme, borderTone())}
      backgroundColor={props.primary && !props.disabled && !props.row ? role(ctx.theme, "hot") : undefined}
      focusedBorderColor={props.row ? undefined : role(ctx.theme, props.primary && !props.disabled ? "hot" : "focus")}
      onMouseUp={(event) => {
        event.stopPropagation()
        press()
      }}
      onKeyDown={activateOn(press)}
    >
      <text fg={role(ctx.theme, labelTone())} selectable={false} wrapMode="none">
        {props.iconOnly ? (
          <b>{icon()}</b>
        ) : props.row ? (
          <RowCaption icon={icon()} label={props.label} bold={props.bold} tone={labelTone()} />
        ) : props.primary || tone() !== "constructive" || props.disabled ? (
          <BoxedCaption caption={caption()} bold={props.primary || props.bold} />
        ) : (
          <>
            <span style={{ fg: role(ctx.theme, iconTone()) }}>
              <b>{`${icon()} `}</b>
            </span>
            <Bolded label={props.label} bold={props.bold} />
          </>
        )}
      </text>
    </box>
  )
}

function RowCaption(props: { icon: string; label: string; bold?: boolean; tone: Role }) {
  return <Caption icon={props.icon} label={props.label} bold={props.bold} />
}

function BoxedCaption(props: { caption: string; bold?: boolean }) {
  return <Bolded label={props.caption} bold={props.bold} />
}

function Caption(props: { icon: string; label: string; bold?: boolean }) {
  // An icon-only control (checkbox/checkmark) draws the glyph once.
  return props.label === props.icon ? <Bolded label={props.icon} bold={props.bold} /> : (
    <>
      <span>{`${props.icon} `}</span>
      <Bolded label={props.label} bold={props.bold} />
    </>
  )
}

function Bolded(props: { label: string; bold?: boolean }) {
  return props.bold ? <b>{props.label}</b> : <>{props.label}</>
}

function actionIcon(label: string) {
  if (/check|retry|refresh/i.test(label)) return "↻"
  if (/context/i.test(label)) return "֎"
  if (/discuss/i.test(label)) return "◇"
  if (/explain|browser/i.test(label)) return "↗"
  if (/dispatch|send/i.test(label)) return "➜"
  if (/close|cancel|ignore/i.test(label)) return "×"
  if (/resolve|restore|apply|save/i.test(label)) return "✓"
  if (/review|report|summary|document|results|findings/i.test(label)) return "▤"
  if (/deselect/i.test(label)) return "☐"
  if (/select/i.test(label)) return "☑"
  if (/prev|back|‹/i.test(label)) return "←"
  if (/next|›/i.test(label)) return "→"
  if (/reduce/i.test(label)) return "⇲"
  if (/panel/i.test(label)) return "◨"
  if (/expand|workspace/i.test(label)) return "⇱"
  return "•"
}

/** Underlined by default; heading actions match the section title instead. */
export function Link(props: {
  id?: string
  label: string
  tone?: Role
  variant?: "heading"
  disabled?: boolean
  onPress: () => void
}) {
  const ctx = usePlugin()
  const press = () => {
    if (!props.disabled) props.onPress()
  }
  return (
    <box
      id={props.id}
      height={1}
      flexShrink={0}
      focusable={!props.disabled}
      onMouseUp={press}
      onKeyDown={activateOn(press)}
    >
      <text
        fg={
          props.variant === "heading"
            ? headingColor(ctx.theme)
            : role(ctx.theme, props.disabled ? "dim" : (props.tone ?? "focus"))
        }
        selectable={false}
        wrapMode="none"
      >
        {props.variant === "heading" ? <b>{props.label}</b> : <u>{props.label}</u>}
      </text>
    </box>
  )
}

/** One row: a bottom border. */
export function Rule(props: { id?: string }) {
  const ctx = usePlugin()
  return (
    <box
      id={props.id}
      height={1}
      width="100%"
      flexShrink={0}
      border={["bottom"]}
      borderColor={role(ctx.theme, "line")}
    />
  )
}

/** Dim uppercase section label. */
export function Label(props: { id?: string; text: string; tone?: Role }) {
  const ctx = usePlugin()
  return (
    <text id={props.id} fg={role(ctx.theme, props.tone ?? "dim")} wrapMode="none" flexShrink={0}>
      {props.text.toUpperCase()}
    </text>
  )
}

/**
 * A content section heading: bold caps, then a rule to the edge, with an optional meta on the
 * right. One blank row above and below gives the section room; it replaces a separate Rule.
 */
export function Heading(props: {
  id?: string
  text: string
  titleAction?: JSX.Element
  meta?: JSX.Element
  metaTone?: Role
  collapsed?: boolean
  compact?: boolean
  onToggle?: () => void
}) {
  const ctx = usePlugin()
  let heading: BoxRenderable | undefined
  const toggle = () => {
    heading?.focus()
    props.onToggle?.()
  }
  return (
    <box
      id={props.id}
      ref={(node: BoxRenderable) => (heading = node)}
      focusable={!!props.onToggle}
      onMouseUp={() => props.onToggle && toggle()}
      onKeyDown={activateOn(toggle)}
      flexDirection="row"
      gap={1}
      height={1}
      flexShrink={0}
      marginTop={props.compact ? 0 : 1}
      marginBottom={props.compact ? 0 : 1}
    >
      <text fg={headingColor(ctx.theme)} wrapMode="none" flexShrink={0} selectable={false}>
        <b>
          {props.onToggle ? `${props.collapsed ? "▶" : "▼"} ` : ""}
          {props.text.toUpperCase()}
        </b>
      </text>
      {props.titleAction === undefined ? null : (
        <box flexShrink={0} height={1} onMouseUp={(event) => event.stopPropagation()}>
          {props.titleAction}
        </box>
      )}
      <box flexGrow={1} minWidth={1} height={1} border={["bottom"]} borderColor={role(ctx.theme, "line")} />
      {props.meta === undefined ? null : typeof props.meta === "string" ? (
        <text fg={role(ctx.theme, props.metaTone ?? "dim")} wrapMode="none" flexShrink={0} selectable={false}>
          {props.meta}
        </text>
      ) : (
        <box flexShrink={0} height={1}>
          {props.meta}
        </box>
      )}
    </box>
  )
}

/** `(●) Label` / `( ) Label`; the whole row chooses. */
export function Radio(props: { id?: string; on: boolean; label: string; width?: number; onPress: () => void }) {
  const ctx = usePlugin()
  return (
    <box
      id={props.id}
      flexDirection="row"
      gap={1}
      height={1}
      flexShrink={0}
      width={props.width}
      focusable
      onMouseUp={() => props.onPress()}
      onKeyDown={activateOn(() => props.onPress())}
    >
      <text fg={role(ctx.theme, props.on ? "focus" : "dim")} wrapMode="none" selectable={false}>
        {props.on ? "(●)" : "( )"}
      </text>
      <text fg={role(ctx.theme, "text")} wrapMode="none" selectable={false}>
        {props.on ? <b>{props.label}</b> : props.label}
      </text>
    </box>
  )
}

/** One row: `▐ Plan ▌ Task`, the active option on a soft pill. */
export function Segmented<T extends string>(props: {
  id?: string
  options: readonly { value: T; label: string }[]
  value: T
  onChange: (value: T) => void
}) {
  const ctx = usePlugin()
  return (
    <box id={props.id} flexDirection="row" height={1} flexShrink={0}>
      <Solid.For each={props.options}>
        {(option) => {
          const active = () => props.value === option.value
          return (
            <box
              id={props.id ? `${props.id}-${option.value}` : undefined}
              flexDirection="row"
              height={1}
              flexShrink={0}
              focusable
              onMouseUp={() => props.onChange(option.value)}
              onKeyDown={activateOn(() => props.onChange(option.value))}
            >
              {active() ? (
                <text wrapMode="none" selectable={false}>
                  <span style={{ fg: role(ctx.theme, "soft") }}>▐</span>
                  <span style={{ fg: role(ctx.theme, "text"), bg: role(ctx.theme, "soft") }}>
                    <b>{` ${option.label} `}</b>
                  </span>
                  <span style={{ fg: role(ctx.theme, "soft") }}>▌</span>
                </text>
              ) : (
                <text fg={role(ctx.theme, "dim")} wrapMode="none" selectable={false}>
                  {` ${option.label}`}
                </text>
              )}
            </box>
          )
        }}
      </Solid.For>
    </box>
  )
}

/** The severity glyph is the checkbox: filled = selected, hollow = not; colour = severity. */
export function GlyphCheckbox(props: {
  id?: string
  severity: Severity
  selected: boolean
  onToggle: () => void
  width?: number
  height?: number
}) {
  const ctx = usePlugin()
  return (
    <box
      id={props.id}
      width={props.width ?? 1}
      height={props.height ?? 1}
      flexShrink={0}
      focusable
      alignItems="center"
      justifyContent="center"
      onMouseUp={() => props.onToggle()}
      onKeyDown={activateOn(() => props.onToggle())}
    >
      <text fg={role(ctx.theme, SEVERITY_ROLE[props.severity])} wrapMode="none" selectable={false}>
        {`${(props.width ?? 1) >= 3 ? "[" : ""}${props.selected ? SEVERITY_FILLED[props.severity] : SEVERITY_HOLLOW[props.severity]}${(props.width ?? 1) >= 3 ? "]" : ""}`}
      </text>
    </box>
  )
}

// Shapes as well as colours: █ high, ▓ medium, ▒ low.
const BAR: Record<Severity, string> = { High: "█", Medium: "▓", Low: "▒" }

/** One row: a proportional high · medium · low bar. */
export function SeverityBar(props: { id?: string; counts: Record<Severity, number>; width: number }) {
  const ctx = usePlugin()
  const widths = () => barWidths(props.counts, props.width)
  return (
    <box id={props.id} height={1} flexShrink={0} overflow="hidden">
      <text wrapMode="none" selectable={false}>
        <Solid.For each={SEVERITY_ORDER.filter((severity) => widths()[severity] > 0)}>
          {(severity) => (
            <span style={{ fg: role(ctx.theme, SEVERITY_ROLE[severity]) }}>
              {BAR[severity].repeat(widths()[severity])}
            </span>
          )}
        </Solid.For>
      </text>
    </box>
  )
}

/** A label/value row with a right-aligned control, e.g. `origin/main · a4c91f2      Change ▸`. */
export function SpreadRow(props: { id?: string; children: JSX.Element; height?: number }) {
  return (
    <box
      id={props.id}
      flexDirection="row"
      justifyContent="space-between"
      gap={1}
      height={props.height ?? 1}
      flexShrink={0}
    >
      {props.children}
    </box>
  )
}

/**
 * A native OpenTUI `<select>` drawn as a radio group: `(●) Plan` / `( ) Task`. Arrow keys
 * and Enter are the select's own; a click picks the row it lands on. Booleans pass
 * `On` / `Off` choices, so the control never has to guess what a tick means.
 */
export function RadioGroup<T extends string>(props: {
  id?: string
  options: readonly { value: T; label: string; description?: string }[]
  value: T
  onChange: (value: T) => void
}) {
  const ctx = usePlugin()
  let select: SelectRenderable | undefined
  const described = () => props.options.some((option) => option.description)
  const lines = () => (described() ? 2 : 1)
  const index = () =>
    Math.max(
      0,
      props.options.findIndex((option) => option.value === props.value),
    )
  const pick = (at: number) => {
    const option = props.options[at]
    if (option) props.onChange(option.value)
  }
  return (
    <select
      id={props.id}
      ref={(node: SelectRenderable) => (select = node)}
      height={props.options.length * lines()}
      width={described() ? "100%" : Math.max(...props.options.map((option) => option.label.length)) + 8}
      flexGrow={described() ? 1 : 0}
      flexShrink={0}
      showDescription={described()}
      showScrollIndicator={false}
      selectedIndex={index()}
      options={props.options.map((option) => ({
        name: `${option.value === props.value ? "(●)" : "( )"} ${option.label}`,
        description: option.description ?? "",
        value: option.value,
      }))}
      backgroundColor={undefined}
      focusedBackgroundColor={undefined}
      textColor={role(ctx.theme, "text")}
      focusedTextColor={role(ctx.theme, "text")}
      selectedBackgroundColor={role(ctx.theme, "selected")}
      selectedTextColor={role(ctx.theme, "text")}
      descriptionColor={role(ctx.theme, "dim")}
      selectedDescriptionColor={role(ctx.theme, "dim")}
      onChange={(at: number) => pick(at)}
      onSelect={(at: number) => pick(at)}
      onMouseUp={(event: MouseEvent) => pick(Math.max(0, Math.floor((event.y - (select?.y ?? event.y)) / lines())))}
    />
  )
}
