// The shared design language reads only resolved OpenCode V2 theme tokens, so every
// plugin follows the user's theme. Each lookup degrades to text.base when a host
// theme lacks the token.

export function feedback(theme, name) {
  return theme?.text?.feedback?.[name]?.base ?? theme?.text?.base
}

// Semantic roles shared by every plugin:
//   hot       primary call to action fill
//   onHot     label drawn on a hot fill
//   high/medium/low  severity, ok/focus  outcome and attention
//   dim       secondary text, line  borders and dividers
//   selected  background of the selected row or tab
// Host colours arrive as hex strings or as OpenTUI RGBA objects, so they are compared by
// value: reference equality never matches two RGBA instances of the same colour.
function channels(color) {
  if (!color) return undefined
  if (typeof color === "string") {
    const hex = color.replace("#", "")
    const full = hex.length === 3 ? [...hex].map((digit) => digit + digit).join("") : hex.slice(0, 6)
    if (!/^[0-9a-f]{6}$/i.test(full)) return undefined
    return [0, 2, 4].map((at) => parseInt(full.slice(at, at + 2), 16))
  }
  if (typeof color.toInts === "function") return color.toInts().slice(0, 3)
  if (typeof color.r === "number") return [color.r, color.g, color.b].map((value) => Math.round(value * 255))
  return undefined
}

// True only when both colours are known and close enough to be unreadable against each other.
function blends(color, background) {
  const a = channels(color)
  const b = channels(background)
  if (!a || !b) return false
  return a.reduce((sum, value, index) => sum + Math.abs(value - b[index]), 0) < 48
}

function visible(color, background) {
  return Boolean(color) && !blends(color, background)
}

function actionFill(theme) {
  return visible(theme?.background?.action?.primary?.base, theme?.background?.base)
}

function hotFill(theme) {
  if (actionFill(theme)) return theme.background.action.primary.base
  const info = feedback(theme, "info")
  return visible(info, theme?.background?.base) ? info : theme?.text?.base
}

const ROLES = {
  text: (theme) => theme?.text?.base,
  dim: (theme) => theme?.text?.muted ?? theme?.text?.faint ?? theme?.text?.base,
  faint: (theme) => theme?.text?.faint ?? theme?.text?.muted ?? theme?.text?.base,
  line: (theme) => theme?.border?.base ?? theme?.text?.muted,
  surface: (theme) => theme?.background?.base,
  // Raised fill behind compact controls, chips and code fragments.
  soft: (theme) => theme?.background?.raised?.high ?? theme?.background?.raised?.base ?? theme?.border?.base,
  // Some hosts paint resting action backgrounds in the page colour; a CTA fill must stand out.
  hot: hotFill,
  onHot: (theme) => (actionFill(theme) ? theme?.text?.action?.primary?.base : undefined) ?? theme?.background?.base ?? theme?.text?.base,
  selected: (theme) => theme?.background?.action?.secondary?.selected ?? theme?.background?.raised?.high ?? theme?.border?.base,
  high: (theme) => feedback(theme, "error"),
  medium: (theme) => feedback(theme, "warning"),
  low: (theme) => feedback(theme, "info"),
  ok: (theme) => feedback(theme, "success"),
  focus: (theme) => feedback(theme, "info"),
  error: (theme) => feedback(theme, "error"),
  warning: (theme) => feedback(theme, "warning"),
}

export function role(theme, name) {
  return (ROLES[name] ?? ROLES.text)(theme)
}

// Status kinds used by StatusLine and status markers across plugins.
const STATUS_ROLES = {
  ready: "low",
  info: "low",
  running: "focus",
  active: "focus",
  success: "ok",
  approved: "ok",
  done: "ok",
  warning: "medium",
  attention: "medium",
  "needs-human": "medium",
  error: "high",
  failed: "high",
  refused: "high",
}

export function statusRole(theme, kind) {
  const name = STATUS_ROLES[kind]
  return name ? role(theme, name) : role(theme, "dim")
}

// Spacing in cells. The host already pads sidebars and dialogs, so groups stay tight.
export const SPACE = Object.freeze({ group: 1, indent: 2, inset: 1, dialogInset: 3, action: 1 })
