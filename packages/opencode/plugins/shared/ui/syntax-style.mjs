// Theme roles → syntax scopes, shared by every plugin's `<markdown>` and `<code>` blocks
// (ported from code-beaver's production mapping). The host does not share its own style, so one
// is built from the shared kit's semantic roles.
//
// Headless honesty: a style must be owned by the renderer's native scene; where that owner is
// absent (the bun test renderer, or a host without native markdown), `syntaxStyleFor` returns
// undefined and callers degrade to plain, un-styled rendering instead of a blank block.
import { SyntaxStyle } from "@opentui/core"
import { role } from "./tokens.mjs"

const SCOPES = {
  default: { role: "text" },
  keyword: { role: "focus" },
  "keyword.control": { role: "focus" },
  "keyword.function": { role: "focus" },
  "keyword.return": { role: "focus" },
  string: { role: "ok" },
  "string.special": { role: "ok" },
  character: { role: "ok" },
  comment: { role: "dim", italic: true },
  number: { role: "medium" },
  boolean: { role: "medium" },
  constant: { role: "medium" },
  "constant.builtin": { role: "medium" },
  function: { role: "low" },
  "function.call": { role: "low" },
  "function.method": { role: "low" },
  type: { role: "medium" },
  "type.builtin": { role: "medium" },
  variable: { role: "text" },
  "variable.builtin": { role: "focus" },
  property: { role: "text" },
  operator: { role: "dim" },
  punctuation: { role: "dim" },
  "punctuation.bracket": { role: "dim" },
  "punctuation.delimiter": { role: "dim" },
  tag: { role: "focus" },
  attribute: { role: "low" },
  "markup.heading": { role: "text", bold: true },
  "markup.strong": { role: "text", bold: true },
  "markup.italic": { role: "text", italic: true },
  "markup.strikethrough": { role: "dim" },
  "markup.quote": { role: "dim", italic: true },
  "markup.list": { role: "focus" },
  "markup.raw": { role: "ok" },
  "markup.raw.block": { role: "text" },
  "markup.link": { role: "focus", underline: true },
  "markup.link.label": { role: "focus", underline: true },
  "markup.link.url": { role: "dim", underline: true },
  conceal: { role: "dim" },
  "diff.plus": { role: "ok" },
  "diff.minus": { role: "high" },
  "diff.delta": { role: "medium" },
  addition: { role: "ok" },
  deletion: { role: "high" },
}

/** The installed chat renderer maps markup.heading directly to markdown.heading. */
function headingColor(theme) {
  return theme?.markdown?.heading ?? role(theme, "focus")
}

export function syntaxStyles(theme) {
  return Object.fromEntries(
    Object.entries(SCOPES).map(([scope, definition]) => {
      const { role: name, ...flags } = definition
      return [scope, { fg: scope === "markup.heading" ? headingColor(theme) : role(theme, name), ...flags }]
    }),
  )
}

const caches = new WeakMap()
const MAX_CACHED = 8

/**
 * One SyntaxStyle per renderer and resolved palette. Native styles belong to the renderer's
 * native scene and must never be reused by another renderer. Returns undefined when the renderer
 * has no native scene — the caller must then render without a style rather than blank.
 */
export function syntaxStyleFor(theme, renderer) {
  const owner = renderer?.nativeScene
  if (!owner) return undefined
  let cache = caches.get(renderer)
  if (!cache) {
    cache = new Map()
    caches.set(renderer, cache)
  }
  const styles = syntaxStyles(theme)
  const key = JSON.stringify(styles)
  let style = cache.get(key)
  if (!style) {
    style = SyntaxStyle.fromStyles(styles, owner)
    cache.set(key, style)
    if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value)
  }
  return style
}
