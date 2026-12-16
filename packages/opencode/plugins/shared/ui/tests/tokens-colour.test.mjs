// Host themes deliver RGBA objects: the CTA accent must never resolve to the page background.
import { test, expect } from "bun:test"
import { RGBA } from "@opentui/core"
import { role } from "../tokens.mjs"
const bg = RGBA.fromHex("#1a1a1a")
const info = RGBA.fromHex("#5c9cf5")
const theme = (primary) => ({ background: { base: bg, action: { primary: { base: primary } } }, text: { base: RGBA.fromHex("#eeeeee"), feedback: { info: { base: info } } } })
test("accent equal to background (distinct RGBA instances) falls back to info", () => {
  expect(role(theme(RGBA.fromHex("#1a1a1a")), "hot")).toBe(info)
})
test("near-identical accent also falls back", () => {
  expect(role(theme(RGBA.fromHex("#1d1d1d")), "hot")).toBe(info)
})
test("a real accent is kept", () => {
  const accent = RGBA.fromHex("#fab283")
  expect(role(theme(accent), "hot")).toBe(accent)
})
test("terminal-default background vs default-background accent falls back", () => {
  const t = theme(RGBA.defaultBackground())
  t.background.base = RGBA.defaultBackground()
  expect(role(t, "hot")).toBe(info)
})
test("hex strings still work", () => {
  expect(role({ background: { base: "#15191e", action: { primary: { base: "#15191e" } } }, text: { feedback: { info: { base: "#9dbbdf" } } } }, "hot")).toBe("#9dbbdf")
})
