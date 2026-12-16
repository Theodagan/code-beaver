import { jsx } from "@opentui/solid/jsx-runtime"
import { createSignal, For, onCleanup, Show } from "solid-js"
import { feedback, role, statusRole } from "./tokens.mjs"
import { disclosure, GLYPH } from "./glyphs.mjs"

// Props that can change are accessors; static props may be plain values.
const read = (value) => (typeof value === "function" ? value() : value)

// rest: outline colour and label colour. fill/onFill: the solid state used for hover and press.
const VARIANTS = {
  neutral: (theme) => ({
    rest: theme?.border?.base ?? theme?.text?.muted,
    text: theme?.text?.base,
    fill: theme?.background?.action?.primary?.base ?? theme?.border?.base,
    onFill: theme?.text?.action?.primary?.base ?? theme?.text?.base,
  }),
  primary: (theme) => ({ rest: role(theme, "hot"), text: role(theme, "onHot"), fill: role(theme, "hot"), onFill: role(theme, "onHot"), solid: true }),
  success: (theme) => accent(theme, feedback(theme, "success")),
  danger: (theme) => accent(theme, feedback(theme, "error")),
  quiet: (theme) => ({ rest: undefined, text: theme?.text?.base, fill: role(theme, "selected"), onFill: theme?.text?.base }),
}

function accent(theme, color) {
  return { rest: color, text: color, fill: color, onFill: theme?.background?.base ?? theme?.text?.base }
}

// Outlined at rest, solid on hover, solid with a bright ring while pressed, muted when disabled.
// Primary is solid at rest; quiet has no outline and fills while hovered or focused.
// Keyboard focus draws a bright ring in the text colour.
export function buttonStyle(theme, variant, { enabled, hover, pressed, focused = false }) {
  const colors = (VARIANTS[variant] ?? VARIANTS.neutral)(theme)
  if (!enabled) {
    const muted = theme?.text?.muted ?? theme?.text?.base
    return { bg: "transparent", fg: muted, border: muted }
  }
  if (pressed) return { bg: colors.fill, fg: colors.onFill, border: theme?.text?.base ?? colors.fill }
  if (hover) return { bg: colors.fill, fg: colors.onFill, border: colors.fill }
  // Keyboard focus keeps the rest look and rings it; quiet buttons have no ring, so they fill.
  const ring = focused ? theme?.text?.base : undefined
  if (colors.solid) return { bg: colors.fill, fg: colors.onFill, border: ring ?? colors.fill }
  if (focused && !colors.rest) return { bg: colors.fill, fg: colors.onFill, border: undefined }
  return { bg: "transparent", fg: colors.text, border: ring ?? colors.rest }
}

// Compact buttons are one terminal row: the button shape is a filled cell run instead of
// an outline. primary is the single accent fill; neutral and danger sit on the soft
// surface; link is underlined accent text; quiet is dim text. Hover lifts to the selected surface, keyboard
// focus fills with the focus colour, and a press inverts to the text colour.
export function compactStyle(theme, variant, { enabled, hover, pressed, focused = false }) {
  const surface = role(theme, "surface")
  if (!enabled) return { bg: variant === "link" ? undefined : role(theme, "soft"), fg: role(theme, "dim") }
  if (pressed) return { bg: role(theme, "text"), fg: surface }
  if (focused) return { bg: role(theme, "focus"), fg: surface }
  if (variant === "primary") return { bg: role(theme, "hot"), fg: role(theme, "onHot") }
  if (variant === "link") return { bg: hover ? role(theme, "soft") : undefined, fg: role(theme, "hot") }
  if (variant === "quiet") return { bg: hover ? role(theme, "soft") : undefined, fg: role(theme, hover ? "text" : "dim") }
  const fg = variant === "danger" ? role(theme, "high") : variant === "success" ? role(theme, "ok") : role(theme, "text")
  return { bg: hover ? role(theme, "selected") : role(theme, "soft"), fg }
}

// Filled compact buttons pad their label; link and quiet text sits flush.
function padded(compact, variant) {
  return compact && !["link", "quiet"].includes(read(variant))
}

// icon, text and shortText are accessors. mode() picks what the button shows:
//   "full"  icon + text          ("🌐 Open in Orca")
//   "short" icon + shortText     ("🌐 Orca"; falls back to text)
//   "icon"  icon only; onHint(text) / onHint() names it while the pointer is over it
export function labelFor(mode, { icon, text, shortText }) {
  if (mode === "icon") return icon ?? text
  const body = mode === "short" ? shortText ?? text : text
  return icon ? `${icon} ${body}` : body
}

// Keyboard focus and Return/Enter/Space activation for a clickable box. Shared by every plugin
// surface (hoisted from the per-plugin copies by the workspace plan, Phase 1).
export const ACTIVATE = new Set(["return", "enter", "space"])
export function focusable(onFocus, onBlur) {
  return (node) => {
    node.focusable = true
    node.on("focused", onFocus)
    node.on("blurred", onBlur)
    onCleanup(() => {
      node.off("focused", onFocus)
      node.off("blurred", onBlur)
    })
  }
}

export function ActionButton({
  ctx,
  id,
  icon = () => undefined,
  text,
  shortText = () => undefined,
  variant = "neutral",
  enabled = () => true,
  onPress,
  mode = () => "full",
  onHint = () => {},
  grow = () => false,
  // Opt in to keyboard focus (Tab, then Return/Enter/Space to activate).
  keyboard = false,
  // One-row filled button (see compactStyle) instead of the rounded outline.
  compact = false,
}) {
  const [hover, setHover] = createSignal(false)
  const [pressed, setPressed] = createSignal(false)
  const [focused, setFocused] = createSignal(false)
  const quiet = read(variant) === "quiet"
  const flat = compact || quiet
  const style = () => {
    const state = { enabled: enabled(), hover: hover(), pressed: pressed(), focused: focused() }
    return compact ? compactStyle(ctx.theme, read(variant), state) : buttonStyle(ctx.theme, read(variant), state)
  }
  const label = () => labelFor(mode(), { icon: icon(), text: text(), shortText: shortText() })
  let node
  return jsx("box", {
    id,
    ...(flat
      ? { height: 1, paddingLeft: padded(compact, variant) ? 1 : 0, paddingRight: padded(compact, variant) ? 1 : 0 }
      : { border: true, borderStyle: "rounded", paddingLeft: 1, paddingRight: 1 }),
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    // grow: share a row equally with siblings (equal basis), so paired rows line up.
    get flexGrow() { return grow() ? 1 : 0 },
    get flexBasis() { return grow() ? 0 : "auto" },
    get backgroundColor() { return style().bg },
    get borderColor() { return flat ? undefined : style().border },
    ref: (value) => {
      node = value
      if (!keyboard) return
      // Keyboard focus names an icon-only button the same way hover does.
      focusable(() => { setFocused(true); if (mode() === "icon") onHint(text()) }, () => { setFocused(false); setPressed(false); onHint() })(value)
    },
    onMouseOver: () => {
      setHover(true)
      if (mode() === "icon") onHint(text())
    },
    onMouseOut: () => {
      setHover(false)
      setPressed(false)
      onHint()
    },
    onMouseDown: () => {
      if (enabled()) setPressed(true)
    },
    // A click is a press and release on the same button; leaving the button cancels it. The
    // release is swallowed either way: a button press must not also activate a clickable
    // ancestor (a quick answer inside a selectable run row, for example).
    onMouseUp: (event) => {
      const click = pressed() && enabled()
      setPressed(false)
      event?.stopPropagation?.()
      if (click) onPress()
    },
    onKeyDown: (key) => {
      if (!ACTIVATE.has(key.name)) return
      key.preventDefault()
      key.stopPropagation()
      if (enabled()) onPress()
    },
    children: jsx("text", {
      wrapMode: "none",
      get fg() { return style().fg },
      // A focusable box lets a press start a text selection over its label; keep labels unselectable.
      ...(keyboard ? { selectable: false } : {}),
      get children() {
        const value = label()
        if (read(variant) === "primary") return jsx("b", { children: value })
        return compact && read(variant) === "link" && enabled() ? jsx("u", { children: value }) : value
      },
    }),
  })
}

// "● label", coloured by status kind (ready, running, success, error, …).
export function StatusLine({ ctx, kind, label, id }) {
  return jsx("text", {
    id,
    wrapMode: "word",
    get fg() { return statusRole(ctx.theme, kind()) },
    get children() { return `${GLYPH.dot} ${label()}` },
  })
}

// Clickable "▼ Title" header with an optional right-aligned meta string.
export function Disclosure({ ctx, id, title, open, onToggle, meta = () => "", metaColor }) {
  const [focused, setFocused] = createSignal(false)
  return jsx("box", {
    id,
    flexDirection: "row",
    justifyContent: "space-between",
    flexShrink: 0,
    height: 1,
    get backgroundColor() { return focused() ? role(ctx.theme, "selected") : undefined },
    ref: focusable(() => setFocused(true), () => setFocused(false)),
    onMouseUp: () => onToggle(),
    onKeyDown: (key) => {
      if (!ACTIVATE.has(key.name)) return
      key.preventDefault()
      key.stopPropagation()
      onToggle()
    },
    children: [
      jsx("text", {
        wrapMode: "none",
        get fg() { return role(ctx.theme, "text") },
        get children() { return jsx("b", { get children() { return `${disclosure(open())} ${title()}` } }) },
      }),
      jsx("text", {
        wrapMode: "none",
        get fg() { return metaColor?.() ?? role(ctx.theme, "dim") },
        get children() { return meta() },
      }),
    ],
  })
}

// Bold title with a muted hint on the same row.
export function SectionHeading({ ctx, title, hint = () => "" }) {
  return jsx("box", {
    flexDirection: "row",
    gap: 1,
    flexShrink: 0,
    children: [
      jsx("text", { get fg() { return role(ctx.theme, "text") }, get children() { return jsx("b", { get children() { return title() } }) } }),
      jsx(Show, {
        get when() { return hint() },
        get children() { return jsx("text", { get fg() { return role(ctx.theme, "dim") }, get children() { return hint() } }) },
      }),
    ],
  })
}

// One row of tabs: "Label · count". The selected tab is bold on the selected fill.
// items(): [{ id, label, count? }]
export function Tabs({ ctx, id, items, selected, onSelect }) {
  return jsx("box", {
    id,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 1,
    flexShrink: 0,
    get children() {
      return jsx(For, {
        get each() { return items() },
        children: (item) => {
          const active = () => selected() === item.id
          const text = () => (item.count === undefined ? item.label : `${item.label}${GLYPH.sep}${item.count}`)
          return jsx("box", {
            id: id ? `${id}-${item.id}` : undefined,
            height: 1,
            flexShrink: 0,
            paddingLeft: 1,
            paddingRight: 1,
            get backgroundColor() { return active() ? role(ctx.theme, "selected") : undefined },
            ref: focusable(() => {}, () => {}),
            onMouseUp: () => onSelect(item.id),
            onKeyDown: (key) => {
              if (!ACTIVATE.has(key.name)) return
              key.preventDefault()
              key.stopPropagation()
              onSelect(item.id)
            },
            children: jsx("text", {
              wrapMode: "none",
              get fg() { return active() ? role(ctx.theme, "text") : role(ctx.theme, "dim") },
              get children() { return active() ? jsx("b", { get children() { return text() } }) : text() },
            }),
          })
        },
      })
    },
  })
}

// Rounded box outlined in a role colour, with a bold title line in the same colour.
export function Callout({ ctx, id, tone = () => "warning", title, children }) {
  return jsx("box", {
    id,
    border: true,
    borderStyle: "rounded",
    paddingLeft: 1,
    paddingRight: 1,
    flexDirection: "column",
    flexShrink: 0,
    get borderColor() { return role(ctx.theme, tone()) },
    get children() {
      return [
        jsx("text", {
          wrapMode: "word",
          get fg() { return role(ctx.theme, tone()) },
          get children() { return jsx("b", { get children() { return title() } }) },
        }),
        children,
      ]
    },
  })
}
