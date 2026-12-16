/** @jsxImportSource @opentui/solid */
import type { JSX } from "@opentui/solid"
import type { Context } from "@opencode/plugin/tui/context"
import { PluginContextProvider } from "@opencode/plugin/tui"

export type DialogContext = Pick<Context, "ui" | "theme"> & Partial<Pick<Context, "keymap" | "renderer">>

/**
 * `ctx.ui.dialog.show` as a promise: the body gets `done(value)`, which settles once and
 * clears the dialog; closing the dialog any other way (Esc) settles with `undefined`.
 * The body is wrapped in the plugin context so the shared controls can read the theme.
 */
export function showDialog<T>(ctx: DialogContext, body: (done: (value?: T) => void) => JSX.Element) {
  return new Promise<T | undefined>((resolve) => {
    let settled = false
    const settle = (value?: T) => {
      if (settled) return false
      settled = true
      resolve(value)
      return true
    }
    const done = (value?: T) => {
      if (settle(value)) ctx.ui.dialog.clear()
    }
    ctx.ui.dialog.show(
      () => <PluginContextProvider value={ctx as Context}>{body(done)}</PluginContextProvider>,
      () => settle(undefined),
    )
  })
}
