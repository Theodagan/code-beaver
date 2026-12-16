/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import type { ImageRenderable } from "@opentui/core"
import { Beaver, BEAVER_COLUMNS, BEAVER_ROWS, BEAVER_GLYPH, BEAVER_IMAGE, plain } from "../src/ui/shared/beaver/Beaver"
import { FULL, HEAD, PALETTE, renderSprite, spriteText } from "../src/ui/shared/beaver/sprites"
import { mount } from "./ui-fixtures-v2"

test("the sprites are rectangular, use only palette letters, and keep the art's size", () => {
  for (const [name, grid, width, height] of [
    ["FULL", FULL, 40, 26],
    ["HEAD", HEAD, 23, 17],
  ] as const) {
    expect([name, grid[0].length, grid.length]).toEqual([name, width, height])
    for (const row of grid) {
      expect(row.length).toBe(width)
      for (const pixel of row) expect(pixel === "." || pixel in PALETTE).toBe(true)
    }
  }
})

test("the backdrop is transparent: the grey and white of the source art are gone", () => {
  const source = readFileSync(new URL("../src/ui/shared/beaver/beaver.svg", import.meta.url), "utf8")
  expect(source).toContain('fill="#cccccc"')
  // The corners of the crop are outside the animal.
  for (const grid of [FULL, HEAD]) {
    expect(grid[0][0]).toBe(".")
    expect(grid[grid.length - 1][0] === "." || grid[grid.length - 1][0] in PALETTE).toBe(true)
  }
  // The enclosed pale pixels of the source became teeth.
  const teeth = FULL.join("")
    .split("")
    .filter((pixel) => pixel === "h" || pixel === "g").length
  expect(teeth).toBeGreaterThan(10)
  expect(PALETTE.h).toBe("#ffffff")
})

test("half-block cells: two pixel rows per terminal row, only half and full blocks", () => {
  const cells = renderSprite(FULL)
  expect([cells[0].length, cells.length]).toEqual([40, 13])
  for (const line of spriteText(FULL)) expect(line).toMatch(/^[ ▀▄█]+$/)
  // Equal pixels collapse into a full block; differing pixels use the upper-half block.
  const pair = renderSprite(["a", "d"])[0][0]
  expect(pair).toEqual({ char: "▀", fg: PALETTE.a, bg: PALETTE.d })
  expect(renderSprite(["a", "a"])[0][0]).toEqual({ char: "█", fg: PALETTE.a })
  expect(renderSprite(["a", "."])[0][0]).toEqual({ char: "▀", fg: PALETTE.a, bg: undefined })
})

test("generated raster and no-color fallback are bundled for a one-line strip", () => {
  expect(readFileSync(BEAVER_IMAGE).subarray(1, 4).toString()).toBe("PNG")
  expect(BEAVER_GLYPH).toHaveLength(1)
  expect(BEAVER_GLYPH[0]).not.toContain("\n")
  expect(plain({ NO_COLOR: "1" })).toBe(true)
  expect(plain({})).toBe(false)
})

for (const size of ["full", "head", "title"] as const)
  test(`renders the ${size} beaver in exactly one terminal row`, async () => {
    const previous = process.env.NO_COLOR
    delete process.env.NO_COLOR
    const { view, settle } = await mount(() => <Beaver size={size} />, { width: 44, height: 16 })
    try {
      await settle()
      const node = view.renderer.root.findDescendantById("cb-beaver")!
      expect([node.width, node.height]).toEqual([BEAVER_COLUMNS[size], BEAVER_ROWS[size]])
      expect(node.height).toBe(1)
      const image = view.renderer.root.findDescendantById("cb-beaver-image") as ImageRenderable
      expect(image).toBeDefined()
      await image.loadPromise
      expect(image.loadError).toBeNull()
      expect(image.image).not.toBeNull()
    } finally {
      view.renderer.destroy()
      if (previous === undefined) delete process.env.NO_COLOR
      else process.env.NO_COLOR = previous
    }
  })
