// The beaver, as pixel grids of palette letters, drawn at their display resolution.
// Source art: beaver.svg (64×64, crispEdges), cropped to the animal. The flat backdrop is
// transparent; the pale enclosed pixels were the teeth. A terminal row holds two pixel rows
// (half-blocks): "▀" with the upper pixel as foreground and the lower as background.

export const PALETTE = {
  a: "#86402d", // outline, dark red-brown
  b: "#86372d", // outline, deeper red
  c: "#4d3d1a", // dark shading
  d: "#864b2d", // fur
  e: "#222222", // eyes, nose, tail checker
  f: "#ffbe99", // cheeks
  g: "#dfe8f5", // teeth shade
  h: "#ffffff", // teeth
} as const

export type Pixel = keyof typeof PALETTE | "."

/** 40×26 px = 40 columns × 13 rows: the whole beaver, for empty states with room. */
export const FULL: readonly string[] = [
  "..........................abbbba........",
  "....................bcc..bddddddbb.cccc.",
  "....................dddaadddddddddbdddd.",
  ".....................addddddddddddddb...",
  ".....................adddddeddddedddb...",
  ".....................dddddddddddddddda..",
  "....................adddddffeeeeefddddb.",
  "...................faddddffffcaafffddddb",
  "...................adddfffffffffffffdddb",
  "..................cbdddfffffffffffffddda",
  "................cadbdddfffffffffffffdddb",
  "...............bdddbdddfffffffffffffdddb",
  "..............addddaddddfffffggfffffdddb",
  ".............addddddbdddddfgghhggfdddddd",
  "...........adddddddddddddddhhhhhhdddddc.",
  "...........bdddddddddbbdddddhhhhddddbb..",
  "..........cddddddddddddbbdddhhhhdddbc...",
  "..........bdddddddddddddddddddddddddb...",
  "..........ddddddddddddddddddddddddddb...",
  ".bcbeec...ddddddddcdddddddddddddddddb...",
  "aeccecbc..ddddddddcddddbdddddcddddbdb...",
  "bbebeebec.dddddddbddddddbddddbddddbdb...",
  "bbcebbebbaddddddbdddddddbddddbdddcdd....",
  ".cebeebeccdddddddddddddddbdddbdddbdd....",
  "...aeeaeacdddddddddadddddddddbddbdde....",
  ".....bebbcdddddddddaddddddddddcdbdb.....",
]

/** 23×17 px = 23 columns × 9 rows: the head alone, for narrower panels. */
export const HEAD: readonly string[] = [
  ".........abbbba........",
  "...bcc..bddddddbb.cccc.",
  "...dddaadddddddddbdddd.",
  "....addddddddddddddb...",
  "....adddddeddddedddb...",
  "....dddddddddddddddda..",
  "...adddddffeeeeefddddb.",
  "..faddddffffcaafffddddb",
  "..adddfffffffffffffdddb",
  ".cbdddfffffffffffffddda",
  "adbdddfffffffffffffdddb",
  "ddbdddfffffffffffffdddb",
  "ddaddddfffffggfffffdddb",
  "dddbdddddfgghhggfdddddd",
  "ddddddddddhhhhhhdddddc.",
  "ddddbbdddddhhhhddddbb..",
  "ddddddbbdddhhhhdddbc...",
]

export interface Cell {
  char: " " | "▀" | "▄" | "█"
  fg?: string
  bg?: string
}

const colour = (pixel: string | undefined) =>
  pixel && pixel !== "." ? PALETTE[pixel as keyof typeof PALETTE] : undefined

/** One terminal row per two pixel rows. Same-colour pairs collapse into a full block. */
export function renderSprite(grid: readonly string[]): Cell[][] {
  const rows: Cell[][] = []
  for (let y = 0; y < grid.length; y += 2) {
    const width = Math.max(grid[y].length, grid[y + 1]?.length ?? 0)
    const row: Cell[] = []
    for (let x = 0; x < width; x++) {
      const top = colour(grid[y][x])
      const bottom = colour(grid[y + 1]?.[x])
      if (top && bottom && top === bottom) row.push({ char: "█", fg: top })
      else if (top) row.push({ char: "▀", fg: top, bg: bottom })
      else if (bottom) row.push({ char: "▄", fg: bottom })
      else row.push({ char: " " })
    }
    rows.push(row)
  }
  return rows
}

/** The sprite's plain characters, for previews and tests. */
export function spriteText(grid: readonly string[]): string[] {
  return renderSprite(grid).map((row) => row.map((cell) => cell.char).join(""))
}
