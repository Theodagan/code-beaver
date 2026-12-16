// Narrowest widths (columns) for each layout. Wide, short and medium are one
// row of buttons, left only once their content would no longer fit:
//   wide    "🌐 Open in Orca", "✕ Refuse"   (needs ~81 columns)
//   short   drop "Open in": "🌐 Orca"       (~65)
//   medium  Refuse/Approve become icons      (~50)
// Below MEDIUM_MIN the layout is a 2x2 grid of equal-width icon buttons.
export const WIDE_MIN = 84
export const SHORT_MIN = 68
export const MEDIUM_MIN = 54

export function layoutFor(width) {
  if (width >= WIDE_MIN) return "wide"
  if (width >= SHORT_MIN) return "short"
  return width >= MEDIUM_MIN ? "medium" : "grid"
}

// Display mode of the viewer buttons and of the decision pair per layout.
export function modesFor(layout) {
  return {
    wide: { viewers: "full", decisions: "full" },
    short: { viewers: "short", decisions: "full" },
    medium: { viewers: "short", decisions: "icon" },
    grid: { viewers: "icon", decisions: "icon" },
  }[layout]
}

// Packs items left to right into `available` columns; the rest is overflow.
export function fitItems(items, available, widthOf) {
  const visible = []
  let used = 0
  for (const item of items) {
    const width = widthOf(item)
    if (used + width > available) break
    visible.push(item)
    used += width
  }
  return { visible, overflow: items.length - visible.length }
}

// Panels narrower than this stack list and detail instead of showing them side by side.
export const PANEL_SPLIT_MIN = 100
