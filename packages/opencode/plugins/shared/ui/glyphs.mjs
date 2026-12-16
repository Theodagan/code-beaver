// One glyph vocabulary for every plugin. Only common geometric and box glyphs that
// terminals draw one cell wide; no emoji or rare symbols, so rows line up.
export const GLYPH = Object.freeze({
  dot: "●",
  open: "▼",
  closed: "▶",
  pointer: "▸",
  check: "✓",
  cross: "✕",
  ellipsis: "…",
  sep: " · ",
  external: "↗",
  menu: "•••",
  branch: "↳",
  unchecked: "☐",
  checked: "☑",
  alert: "!",
})

export const SEVERITY = Object.freeze({ High: "●", Medium: "▲", Low: "◆" })

// Severity shapes as selection marks: filled = selected, hollow = not selected. The shape
// still differs per severity, so selection and severity never rely on colour alone.
export const SEVERITY_FILLED = SEVERITY
export const SEVERITY_HOLLOW = Object.freeze({ High: "○", Medium: "△", Low: "◇" })

// Run-state markers: running, needs a human, failed, idle.
export const STATUS_MARKERS = Object.freeze({ active: "●", "needs-human": "◐", failed: "▪", idle: "·" })

export const SPINNER = Object.freeze(["◐", "◓", "◑", "◒"])

export function disclosure(open) {
  return open ? GLYPH.open : GLYPH.closed
}
