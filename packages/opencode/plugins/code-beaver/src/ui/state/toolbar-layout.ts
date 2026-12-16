export interface ToolbarItem {
  label: string
  short?: string
  icon: string
  /** Higher-priority actions retain their labels longer. */
  priority?: number
}

/** OpenCode's terminal renderer runs on Bun; use its Unicode terminal-cell measurement. */
const terminal = globalThis as typeof globalThis & { Bun: { stringWidth(text: string): number } }
export const cells = (text: string) => terminal.Bun.stringWidth(text)

export const buttonCaption = (icon: string, label: string) => (label ? `${icon} ${label}` : icon)

export function fitToolbar(items: readonly ToolbarItem[], available: number) {
  const labels = items.map((item) => item.label)
  let padding = 1
  let gap = 1
  const width = () =>
    items.reduce((sum, item, i) => sum + cells(buttonCaption(item.icon, labels[i])) + 2 + padding * 2, 0) +
    Math.max(0, items.length - 1) * gap
  const order = items.map((_, i) => i).sort((a, b) => (items[a].priority ?? 0) - (items[b].priority ?? 0) || b - a)
  // Exhaust short labels before reducing any action to its icon.
  for (const i of order) {
    if (width() <= available) break
    labels[i] = items[i].short ?? labels[i]
  }
  for (const i of order) {
    if (width() <= available) break
    labels[i] = ""
  }
  if (width() > available) padding = 0
  if (width() > available) gap = 0
  return { labels, padding, gap, width: width(), fits: width() <= available }
}
