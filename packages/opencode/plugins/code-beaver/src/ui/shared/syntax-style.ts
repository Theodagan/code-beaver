import { SyntaxStyle, type ColorInput, type CliRenderer, type StyleDefinitionInput } from "@opentui/core"
import type { Context } from "@opencode/plugin/tui/context"
import { role, type Role } from "./kit.ts"

type Theme = Context["theme"]

/**
 * Theme roles → syntax scopes. `<markdown>` and `<code>` require a `syntaxStyle`, and the
 * host does not share its own, so one is built from the plugin's semantic roles.
 */
const SCOPES: Record<string, { role: Role; bold?: boolean; italic?: boolean; underline?: boolean; dim?: boolean }> = {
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
  // Markdown (OpenTUI's markdown renderer scopes).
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
  // Unified diffs (patch preview).
  "diff.plus": { role: "ok" },
  "diff.minus": { role: "high" },
  "diff.delta": { role: "medium" },
  addition: { role: "ok" },
  deletion: { role: "high" },
}

/** The installed chat renderer maps markup.heading directly to markdown.heading. */
export function headingColor(theme: Theme): ColorInput {
  return (theme as Theme & { markdown?: { heading?: ColorInput } }).markdown?.heading ?? role(theme, "focus")
}

export function syntaxStyles(theme: Theme): Record<string, StyleDefinitionInput> {
  return Object.fromEntries(
    Object.entries(SCOPES).map(([scope, { role: name, ...flags }]) => [
      scope,
      { fg: scope === "markup.heading" ? headingColor(theme) : role(theme, name), ...flags },
    ]),
  )
}

const caches = new WeakMap<CliRenderer, Map<string, SyntaxStyle>>()
const MAX_CACHED = 8

/**
 * One SyntaxStyle per renderer and resolved palette. Native styles belong to the
 * renderer scene and must never be reused by another renderer. A theme store
 * updated in place (light ↔ dark) gets a new style while repeated renders reuse one.
 */
export function syntaxStyleFor(theme: Theme, renderer: CliRenderer): SyntaxStyle {
  let cache = caches.get(renderer)
  if (!cache) {
    cache = new Map()
    caches.set(renderer, cache)
  }
  const styles = syntaxStyles(theme)
  const key = JSON.stringify(styles)
  let style = cache.get(key)
  if (!style) {
    // The installed host requires its native scene as the resource owner. The
    // older standalone OpenTUI types omit that argument (and ignore it at runtime).
    const owner = (renderer as CliRenderer & { nativeScene?: object }).nativeScene
    const fromStyles = SyntaxStyle.fromStyles as (
      styles: Record<string, StyleDefinitionInput>,
      owner: object | undefined,
    ) => SyntaxStyle
    style = fromStyles(styles, owner)
    cache.set(key, style)
    // Older palettes may still be mounted somewhere; dropping them from the cache is
    // enough (destroying a style still in use would break its renderables).
    if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!)
  }
  return style
}
