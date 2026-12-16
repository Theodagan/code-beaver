import { GLYPH } from "./glyphs.mjs"

// Truncates to at most `max` characters (code points), ending with an ellipsis.
export function truncate(value, max) {
  const chars = [...String(value ?? "")]
  if (chars.length <= max) return chars.join("")
  return max <= 1 ? GLYPH.ellipsis.slice(0, max) : `${chars.slice(0, max - 1).join("")}${GLYPH.ellipsis}`
}

// Joins the non-empty parts with the shared " · " separator.
export function joinMeta(...parts) {
  return parts.flat().filter((part) => part !== undefined && part !== null && part !== "").join(GLYPH.sep)
}

export function divider(width) {
  return "─".repeat(Math.max(0, width))
}

// "45s ago", "5m ago", "3h ago", "2d ago" relative to now.
export function relativeStamp(time, now = Date.now()) {
  if (!Number.isFinite(time)) return ""
  const seconds = Math.max(0, Math.round((now - time) / 1000))
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.round(hours / 24)}d ago`
}

export function formatError(error) {
  return error instanceof Error ? error.message : String(error)
}
