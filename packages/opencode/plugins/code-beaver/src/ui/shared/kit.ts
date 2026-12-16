// Typed bridge to the shared plugin design kit (plugins/shared/ui), so Code Beaver
// draws with the same tokens, glyphs and controls as the other plugins.
import * as kit from "../../../../shared/ui/index.mjs"
import type { Context } from "@opencode/plugin/tui/context"
import type { JSX } from "@opentui/solid"

type Theme = Context["theme"]
export type Role =
  | "text"
  | "dim"
  | "faint"
  | "line"
  | "surface"
  | "soft"
  | "hot"
  | "onHot"
  | "selected"
  | "high"
  | "medium"
  | "low"
  | "ok"
  | "focus"
  | "error"
  | "warning"

export const role = kit.role as (theme: Theme, name: Role) => string
export const statusRole = kit.statusRole as (theme: Theme, kind: string | undefined) => string
export const GLYPH = kit.GLYPH
export const SEVERITY = kit.SEVERITY as Readonly<Record<"High" | "Medium" | "Low", string>>
/** Selection marks: filled = selected, hollow = not selected; the shape still names the severity. */
export const SEVERITY_FILLED = kit.SEVERITY_FILLED as Readonly<Record<"High" | "Medium" | "Low", string>>
export const SEVERITY_HOLLOW = kit.SEVERITY_HOLLOW as Readonly<Record<"High" | "Medium" | "Low", string>>
export const SPINNER = kit.SPINNER as readonly string[]
export const SPACE = kit.SPACE
export const joinMeta = kit.joinMeta as (...parts: unknown[]) => string
export const truncate = kit.truncate as (value: unknown, max: number) => string
export const PANEL_SPLIT_MIN = kit.PANEL_SPLIT_MIN as number

export function notify(
  ctx: { ui: { toast: { show: (input: never) => void } } } | Context,
  input: { message: unknown; variant?: "info" | "success" | "warning" | "error"; duration?: number },
) {
  ;(kit.notify as unknown as (ctx: unknown, input: Record<string, unknown>) => void)(ctx, {
    product: "Code Beaver",
    ...input,
  })
}

type Accessor<T> = () => T
export type ButtonVariant = "neutral" | "primary" | "success" | "danger" | "quiet" | "link"
export interface ActionButtonProps {
  ctx: { theme: Theme }
  id?: string
  icon?: Accessor<string | undefined>
  text: Accessor<string>
  shortText?: Accessor<string | undefined>
  variant?: ButtonVariant
  enabled?: Accessor<boolean>
  onPress: () => void
  mode?: Accessor<"full" | "short" | "icon">
  onHint?: (hint?: string) => void
  grow?: Accessor<boolean>
  keyboard?: boolean
  compact?: boolean
}
export const ActionButton = kit.ActionButton as unknown as (props: ActionButtonProps) => JSX.Element

export const Disclosure = kit.Disclosure as unknown as (props: {
  ctx: { theme: Theme }
  id?: string
  title: Accessor<string>
  open: Accessor<boolean>
  onToggle: () => void
  meta?: Accessor<JSX.Element | string>
  metaColor?: Accessor<string>
}) => JSX.Element

export const Tabs = kit.Tabs as unknown as (props: {
  ctx: { theme: Theme }
  id?: string
  items: Accessor<{ id: string; label: string; count?: number }[]>
  selected: Accessor<string>
  onSelect: (id: string) => void
}) => JSX.Element

export const Callout = kit.Callout as unknown as (props: {
  ctx: { theme: Theme }
  id?: string
  tone?: Accessor<Role>
  title: Accessor<string>
  children?: JSX.Element
}) => JSX.Element

export const StatusLine = kit.StatusLine as unknown as (props: {
  ctx: { theme: Theme }
  id?: string
  kind: Accessor<string | undefined>
  label: Accessor<string>
}) => JSX.Element
