// Title-first finding cards with real file links and explicit actions. Old ID-only anchor
// tokens still render as compact navigation strips; scope/reset identity guards all actions.
import {
  BoxRenderable,
  ScrollBoxRenderable,
  TextRenderable,
  bold,
  fg,
  link,
  reverse,
  t,
  type Renderable,
  type RenderContext,
} from "@opentui/core"
import { fileHref } from "../shared/file-reference.ts"

export interface AnchorToken {
  text: string
}

export interface ChatAnchorOptions {
  severityTone?: (severity: "High" | "Medium" | "Low") => string | undefined
  text?: () => string | undefined
  onDiscuss?: (id: string) => void
  onExplain?: (id: string) => void
  /** Chat → panel: toggles this review's summary in the panel. */
  onToggleReview?: (reviewId: string) => void
  /** Whether the review still exists in the current scope; a dissolved review's button is inert. */
  canToggleReview?: (reviewId: string) => boolean
  canAct?: (id: string) => boolean
  canExplain?: (id: string) => boolean
  scope?: () => string | undefined
  renderer: () => RenderContext | undefined
  /** The finding's severity colour, glyph and the dim/hot roles, read at render time. */
  severityColor: (id: string) => string | undefined
  marker: (id: string) => string
  dim: () => string | undefined
  hot: () => string | undefined
  /** Chat → sidebar: a click on the strip makes the finding current. */
  onPick: (id: string) => void
  flashMs?: number
}

const FINDING_ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/

export type JumpResult = "jumped" | "fallback" | "missing"

export function createChatAnchors(options: ChatAnchorOptions) {
  const anchors = new Map<string, BoxRenderable[]>()
  const flashes = new Map<BoxRenderable, ReturnType<typeof setTimeout>>()
  const scopes = new WeakMap<BoxRenderable, string | undefined>()
  let disposed = false

  const mounted = (node: BoxRenderable) => !node.isDestroyed && !!node.parent

  function live(id: string) {
    const list = (anchors.get(id) ?? []).filter((node) => !node.isDestroyed)
    if (list.length) anchors.set(id, list)
    else anchors.delete(id)
    return list
  }

  /** `[Review] <name>` / `<reviewId>` / `Toggle summary` / `scope:…`: one button for the review summary. */
  function renderReview(rows: string[]): Renderable | undefined {
    const name = /^\[Review\] (.+)$/.exec(rows[0])?.[1]
    const reviewId = rows[1]
    const renderer = options.renderer()
    if (disposed || !renderer || !name || !reviewId || rows[2] !== "Toggle summary" || !FINDING_ID.test(reviewId))
      return undefined
    const scope = rows[3]?.startsWith("scope:") ? rows[3].slice(6) : undefined
    const anchor = new BoxRenderable(renderer, {
      id: `cb-review-${reviewId}-${live(`review:${reviewId}`).length}`,
      flexDirection: "column",
      marginTop: 1,
      marginBottom: 1,
      flexShrink: 0,
      border: ["left"],
      borderStyle: "heavy",
      borderColor: options.dim(),
      paddingLeft: 1,
    })
    anchor.add(
      new TextRenderable(renderer, {
        id: `${anchor.id}-title`,
        content: t`${bold(name)}`,
        fg: options.text?.() ?? options.dim(),
        wrapMode: "word",
      }),
    )
    const run = () => {
      const current = !options.scope || (!!scope && scope === options.scope())
      if (current && (options.canToggleReview?.(reviewId) ?? true)) options.onToggleReview?.(reviewId)
    }
    const button = new BoxRenderable(renderer, {
      id: `${anchor.id}-toggle`,
      height: 1,
      focusable: true,
      onMouseUp: (event) => {
        event.stopPropagation()
        run()
      },
      onKeyDown: (event) => {
        if (["return", "enter", "space"].includes(event.name)) {
          event.preventDefault()
          event.stopPropagation()
          run()
        }
      },
    })
    const title = "▤ Toggle summary"
    const caption = new TextRenderable(renderer, { content: t`${bold(title)}`, fg: options.hot(), selectable: false })
    button.add(caption)
    button.on("focused", () => {
      if (!disposed && !caption.isDestroyed) caption.content = t`${reverse(title)}`
    })
    button.on("blurred", () => {
      if (!disposed && !caption.isDestroyed) caption.content = t`${bold(title)}`
    })
    anchor.add(button)
    anchors.set(`review:${reviewId}`, [...live(`review:${reviewId}`), anchor])
    return anchor
  }

  function render(token: AnchorToken): Renderable | undefined {
    const rows = token.text.trim().split("\n")
    if (rows[0]?.startsWith("[Review] ")) return renderReview(rows)
    const rich = /^\[(High|Medium|Low)\] (.+)$/.exec(rows[0])
    const metadata = rich ? /^([A-Za-z][A-Za-z0-9_-]{0,63}) · (.+)$/.exec(rows[1] ?? "") : undefined
    if (
      rich &&
      (!metadata || !["Details · Discuss · Explain", "Details · Set as context · Discuss · Explain"].includes(rows[2]))
    )
      return undefined
    const id = metadata?.[1] ?? rows[0]
    const scopeLine = rows[rich ? 3 : 1]
    const scope = scopeLine?.startsWith("scope:") ? scopeLine.slice(6) : undefined
    const renderer = options.renderer()
    if (disposed || !renderer || !FINDING_ID.test(id)) return undefined
    const existing = live(id)
    // Recurring findings can appear in several reports: ids must stay unique for scrollChildIntoView.
    const anchor = new BoxRenderable(renderer, {
      id: existing.length ? `cb-anchor-${id}~${existing.length}` : `cb-anchor-${id}`,
      flexDirection: rich ? "column" : "row",
      gap: 1,
      ...(rich ? { marginTop: 1, marginBottom: 1 } : { height: 1 }),
      flexShrink: 0,
      border: ["left"],
      borderStyle: "heavy",
      borderColor: options.severityColor(id) ?? options.dim(),
      paddingLeft: 1,
    })
    const active = () =>
      (!options.scope || (!!scope && scope === options.scope())) && (!options.canAct || options.canAct(id))
    if (rich && metadata) {
      const color =
        options.severityTone?.(rich[1] as "High" | "Medium" | "Low") ??
        options.severityColor(id) ??
        options.dim() ??
        "#888888"
      anchor.add(
        new TextRenderable(renderer, {
          id: `${anchor.id}-title`,
          content: t`${fg(color)(`${rich[1]} · `)}${bold(rich[2])}`,
          fg: options.text?.() ?? options.dim(),
          wrapMode: "word",
        }),
      )
      const location = metadata[2]
      const numeric = /:(\d+)(?:[-–:](\d+))?$/.exec(location)
      const path = numeric ? location.slice(0, numeric.index) : location.split(":")[0]
      const url =
        path.startsWith("/") && !/[\x00-\x1f\x7f]/.test(path)
          ? fileHref(path, numeric ? `${numeric[1]}${numeric[2] ? `-${numeric[2]}` : ""}` : undefined)
          : undefined
      anchor.add(
        new TextRenderable(renderer, {
          id: `${anchor.id}-metadata`,
          content: url ? t`${id} · ${link(url)(location)}` : `${id} · ${location}`,
          fg: options.dim(),
          wrapMode: "word",
        }),
      )
      const actions = new BoxRenderable(renderer, {
        id: `${anchor.id}-actions`,
        flexDirection: "row",
        flexWrap: "wrap",
        gap: 2,
      })
      const add = (name: string, title: string, callback?: (id: string) => void, allowed = () => true) => {
        if (!callback) return
        const run = () => {
          if (active() && allowed()) callback(id)
        }
        const button = new BoxRenderable(renderer, {
          id: `${anchor.id}-${name}`,
          height: 1,
          focusable: true,
          onMouseUp: (event) => {
            event.stopPropagation()
            run()
          },
          onKeyDown: (event) => {
            if (["return", "enter", "space"].includes(event.name)) {
              event.preventDefault()
              event.stopPropagation()
              run()
            }
          },
        })
        const caption = new TextRenderable(renderer, {
          content: name === "details" ? t`${bold(title)}` : title,
          fg: options.hot(),
          selectable: false,
        })
        button.add(caption)
        button.on("focused", () => {
          if (!disposed && !caption.isDestroyed) caption.content = t`${reverse(title)}`
        })
        button.on("blurred", () => {
          if (!disposed && !caption.isDestroyed) caption.content = name === "details" ? t`${bold(title)}` : title
        })
        actions.add(button)
      }
      add("details", "▤ Details", options.onPick)
      add("discuss", "◇ Discuss", options.onDiscuss)
      add("explain", "↗ Explain", options.onExplain, () => options.canExplain?.(id) ?? true)
      anchor.add(actions)
    } else
      anchor.add(
        new TextRenderable(renderer, {
          content: `${options.marker(id)} ${id} · Details ▸`,
          fg: options.dim(),
          selectable: false,
        }),
      )
    scopes.set(anchor, scope)
    anchor.onMouseUp = () => {
      if (!rich && active()) options.onPick(id)
    }
    anchors.set(id, [...existing, anchor])
    return anchor
  }

  /** The newest mounted anchor for a finding (the latest report that names it). */
  function find(id: string) {
    return live(id)
      .filter(
        (node) => mounted(node) && (!options.scope || (!!scopes.get(node) && scopes.get(node) === options.scope())),
      )
      .at(-1)
  }

  function scrollTo(anchor: BoxRenderable) {
    let node: Renderable | null = anchor.parent
    while (node && !(node instanceof ScrollBoxRenderable)) node = node.parent
    if (node) node.scrollChildIntoView(anchor.id)
    flash(anchor)
    return !!node
  }

  function flash(anchor: BoxRenderable) {
    const previous = flashes.get(anchor)
    if (previous) clearTimeout(previous)
    const id = [...anchors].find(([, list]) => list.includes(anchor))?.[0]
    const rest = (id && options.severityColor(id)) ?? options.dim()
    const hot = options.hot()
    if (hot) anchor.borderColor = hot
    const timer = setTimeout(() => {
      flashes.delete(anchor)
      if (!anchor.isDestroyed && rest) anchor.borderColor = rest
    }, options.flashMs ?? 1000)
    flashes.set(anchor, timer)
  }

  /**
   * Sidebar → chat. Without a mounted anchor for `id`, jumps to the first mounted anchor of
   * `fallbackIds` (the same review) and reports "fallback"; "missing" when none is mounted.
   */
  function jump(id: string, fallbackIds: readonly string[] = []): JumpResult {
    const anchor = find(id)
    if (anchor && scrollTo(anchor)) return "jumped"
    for (const other of fallbackIds) {
      const candidate = find(other)
      if (candidate && scrollTo(candidate)) return "fallback"
    }
    return "missing"
  }

  /** "Show in chat ↑" while a review runs: the chat's end, found through any mounted anchor. */
  function bottom() {
    for (const list of anchors.values())
      for (const anchor of list) {
        if (!mounted(anchor)) continue
        let node: Renderable | null = anchor.parent
        while (node && !(node instanceof ScrollBoxRenderable)) node = node.parent
        if (node) {
          node.scrollTo({ x: node.scrollLeft, y: node.scrollHeight })
          return true
        }
      }
    return false
  }

  return {
    render,
    find,
    jump,
    bottom,
    /** Mounted anchor ids (for diagnostics and tests). */
    ids: () => [...anchors.keys()].filter((id) => !!find(id)),
    dispose() {
      disposed = true
      for (const timer of flashes.values()) clearTimeout(timer)
      flashes.clear()
      anchors.clear()
    },
  }
}

export type ChatAnchors = ReturnType<typeof createChatAnchors>
