/** @jsxImportSource @opentui/solid */
// Wireframe §2: dropdowns are an absolute <box> holding a <select>. The same options can go
// through `ctx.ui.dialog.select` instead (one helper, one flag): if the host sidebar clips
// absolute children, or there is not enough room under the anchor, the dialog is used.
import { createSignal } from "solid-js"
import type { Context } from "@opencode/plugin/tui/context"
import type { MouseEvent, SelectRenderable } from "@opentui/core"
import { usePlugin } from "@opencode/plugin/tui"
import { role } from "./kit.ts"

export type MenuPresentation = "overlay" | "dialog"

export interface MenuOption<T> {
  name: string
  description?: string
  value: T
  disabled?: boolean
}

export interface MenuRequest<T> {
  id: string
  title: string
  options: readonly MenuOption<T>[]
  current?: T
  /** Overlay placement inside the host root, in cells. */
  top: number
  left?: number
  right?: number
  width: number
  onChoose: (value: T) => void
}

/** Rows the overlay needs: its options plus the rounded border. */
export const menuHeight = (request: Pick<MenuRequest<unknown>, "options">) => request.options.length + 2

/**
 * Menu state for one surface. `open` shows the overlay when the presentation is "overlay"
 * and `room` (cells available under the anchor inside the host) fits it; otherwise it
 * falls back to the host's select dialog.
 */
export function createMenus(ctx: Pick<Context, "ui">, presentation: () => MenuPresentation = () => "overlay") {
  const [active, setActive] = createSignal<MenuRequest<unknown>>()
  async function viaDialog<T>(request: MenuRequest<T>) {
    const value = await ctx.ui.dialog.select<T>({
      title: request.title,
      current: request.current,
      options: request.options.map((option) => ({
        title: option.name,
        value: option.value,
        ...(option.description ? { description: option.description } : {}),
        ...(option.disabled ? { disabled: true } : {}),
      })),
    })
    if (value !== undefined) request.onChoose(value)
  }
  return {
    active,
    open<T>(request: MenuRequest<T>, room = Number.POSITIVE_INFINITY) {
      if (presentation() === "dialog" || room < menuHeight(request)) {
        setActive(undefined)
        void viaDialog(request)
        return "dialog" as const
      }
      setActive(() => request as MenuRequest<unknown>)
      return "overlay" as const
    },
    close: () => setActive(undefined),
  }
}

export type Menus = ReturnType<typeof createMenus>

/** The overlay itself: a click-outside backdrop plus the bordered <select>. Esc closes. */
export function MenuOverlay(props: { menus: Menus }) {
  const ctx = usePlugin()
  let select: SelectRenderable | undefined
  const request = () => props.menus.active()
  const enabled = () => request()?.options.filter((option) => !option.disabled) ?? []
  const choose = (index: number) => {
    const current = request()
    const option = enabled()[index]
    props.menus.close()
    if (current && option) current.onChoose(option.value)
  }
  ctx.keymap?.layer?.(() => ({
    enabled: () => !!request(),
    target: () => select,
    commands: [{ title: "Close menu", bind: "escape", run: () => props.menus.close() }],
  }))
  return (
    <>
      {request() ? (
        <>
          <box
            id="cb-menu-backdrop"
            position="absolute"
            top={0}
            left={0}
            width="100%"
            height="100%"
            zIndex={9}
            onMouseUp={() => props.menus.close()}
          />
          <box
            id={request()!.id}
            position="absolute"
            top={request()!.top}
            left={request()!.left}
            right={request()!.right}
            width={request()!.width}
            zIndex={10}
            border
            borderStyle="rounded"
            borderColor={role(ctx.theme, "line")}
            backgroundColor={role(ctx.theme, "surface")}
          >
            <select
              id={`${request()!.id}-select`}
              ref={(node: SelectRenderable) => (select = node)}
              focused
              height={enabled().length}
              showDescription={false}
              options={enabled().map((option) => ({
                name: option.name,
                description: option.description ?? "",
                value: option.value,
              }))}
              selectedIndex={Math.max(
                0,
                enabled().findIndex((option) => option.value === request()!.current),
              )}
              backgroundColor={role(ctx.theme, "surface")}
              focusedBackgroundColor={role(ctx.theme, "surface")}
              textColor={role(ctx.theme, "text")}
              focusedTextColor={role(ctx.theme, "text")}
              selectedBackgroundColor={role(ctx.theme, "selected")}
              selectedTextColor={role(ctx.theme, "text")}
              descriptionColor={role(ctx.theme, "dim")}
              onSelect={(index) => choose(index)}
              onMouseUp={(event: MouseEvent) => choose(Math.max(0, event.y - (select?.y ?? event.y)))}
            />
          </box>
        </>
      ) : null}
    </>
  )
}
