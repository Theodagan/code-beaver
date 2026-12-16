/** @jsxImportSource @opentui/solid */
import { expect, spyOn, test } from "bun:test"
import { RGBA, SyntaxStyle, type BoxRenderable } from "@opentui/core"
import { Button, Heading, Link, Radio, Rule, SeverityBar } from "../src/ui/shared/Controls"
import { syntaxStyleFor, syntaxStyles } from "../src/ui/shared/syntax-style"
import { role } from "../src/ui/shared/kit"
import { mount } from "./ui-fixtures-v2"
import { lightTheme, theme } from "./native-theme"

for (const palette of [theme, lightTheme])
  test(`buttons are outlined 3-row boxes, primary filled hot; keyboard activates (${palette === theme ? "dark" : "light"})`, async () => {
    let presses = 0
    const { view, settle, frame } = await mount(
      () => (
        <box flexDirection="column">
          <box flexDirection="row" gap={1}>
            <Button id="primary" primary label="Dispatch ▸" onPress={() => presses++} />
            <Button id="plain" label="Cancel" onPress={() => presses++} />
            <Button id="off" label="Off" disabled onPress={() => presses++} />
          </box>
          <Link id="link" label="Change ▸" onPress={() => presses++} />
          <Radio id="radio" on label="Plan" onPress={() => presses++} />
          <Rule />
          <SeverityBar counts={{ High: 2, Medium: 1, Low: 1 }} width={8} />
        </box>
      ),
      { width: 40, height: 10 },
      { theme: palette },
    )
    try {
      await settle(1)
      const text = frame()
      expect(text).toContain("➜ Dispatch ▸")
      expect(text).toContain("× Cancel")
      expect(text).toContain("• Off")
      expect(text).toContain("Change ▸")
      expect(text).toContain("(●) Plan")
      expect(text).toContain("────────")
      expect(text).toContain("████▓▓▒▒")
      const primary = view.renderer.root.findDescendantById("primary") as BoxRenderable
      const plain = view.renderer.root.findDescendantById("plain") as BoxRenderable
      expect(primary.height).toBe(3)
      expect(primary.backgroundColor.toString()).toBe(RGBA.fromHex(role(palette as never, "hot")).toString())
      expect(plain.backgroundColor.a).toBe(0)
      const off = view.renderer.root.findDescendantById("off")!
      await view.mockMouse.click(off.x + 1, off.y + 1)
      expect(presses).toBe(0)
      plain.focus()
      view.mockInput.pressKey("RETURN")
      view.mockInput.pressKey(" ")
      expect(presses).toBe(2)
      view.renderer.root.findDescendantById("link")!.focus()
      view.mockInput.pressKey("RETURN")
      expect(presses).toBe(3)
      await view.mockMouse.click(primary.x + 2, primary.y + 1)
      expect(presses).toBe(4)
    } finally {
      view.renderer.destroy()
    }
  })

test("syntax styles come from theme roles and are memoised per renderer and palette", () => {
  const styles = syntaxStyles(theme as never)
  expect(styles.keyword.fg).toBe(role(theme as never, "focus"))
  expect(styles.string.fg).toBe(role(theme as never, "ok"))
  expect(styles.comment.fg).toBe(role(theme as never, "dim"))
  expect(styles["markup.strong"].bold).toBe(true)
  // Enforce the installed host's owner requirement even with the older local library.
  const fromStyles = SyntaxStyle.fromStyles
  const created: SyntaxStyle[] = []
  const factory = spyOn(SyntaxStyle, "fromStyles").mockImplementation((styles, owner?: object) => {
    if (!owner) throw new Error("SyntaxStyle requires an explicit resource owner")
    const style = fromStyles(styles)
    created.push(style)
    return style
  })
  const first = { nativeScene: {} }
  const second = { nativeScene: {} }
  try {
    const dark = syntaxStyleFor(theme as never, first as never)
    expect(syntaxStyleFor(theme as never, first as never)).toBe(dark)
    expect(syntaxStyleFor(lightTheme as never, first as never)).not.toBe(dark)
    expect(syntaxStyleFor(theme as never, second as never)).not.toBe(dark)
    expect(factory).toHaveBeenCalledTimes(3)
    expect(factory.mock.calls.map((call) => call[1])).toEqual([
      first.nativeScene,
      first.nativeScene,
      second.nativeScene,
    ])
  } finally {
    factory.mockRestore()
    for (const style of created) style.destroy()
  }
})

// Regression: link text was drawn in the CTA fill colour, which some themes paint in (nearly) the
// page colour, so every link vanished. Links must be drawn in a colour that stands off the page.
for (const palette of [theme, lightTheme])
  test(`links are drawn in a colour distinct from the page (${palette === theme ? "dark" : "light"})`, async () => {
    const { view, settle } = await mount(
      () => <Link id="link" label="⤡ Reduce" onPress={() => {}} />,
      {
        width: 20,
        height: 3,
      },
      { theme: palette },
    )
    try {
      await settle()
      const text = view.renderer.root.findDescendantById("link")!.getChildren()[0] as unknown as { fg: RGBA }
      expect(text.fg.toString()).toBe(RGBA.fromHex(role(palette as never, "focus")).toString())
      expect(text.fg.toString()).not.toBe(RGBA.fromHex(role(palette as never, "surface")).toString())
    } finally {
      view.renderer.destroy()
    }
  })

for (const palette of [theme, lightTheme])
  test(`section titles use the chat markdown heading token (${palette === theme ? "dark" : "light"})`, async () => {
    const { view, settle } = await mount(
      () => <Heading id="section-title" text="Problem" />,
      { width: 40, height: 6 },
      { theme: palette },
    )
    try {
      await settle(1)
      const text = view.renderer.root.findDescendantById("section-title")!.getChildren()[0] as unknown as { fg: RGBA }
      expect(text.fg.toString()).toBe(RGBA.fromHex(palette.markdown.heading).toString())
      expect(syntaxStyles(palette as never)["markup.heading"].fg).toBe(palette.markdown.heading)
    } finally {
      view.renderer.destroy()
    }
  })

for (const palette of [theme, lightTheme])
  test(`row-mode buttons are one-row inline controls with success tone and bold (${palette === theme ? "dark" : "light"})`, async () => {
    let presses = 0
    const { view, settle } = await mount(
      () => (
        <box flexDirection="row" justifyContent="flex-end" gap={2}>
          <Button id="row-check" row label="Check" icon="↻" tone="constructive" onPress={() => presses++} />
          <Button id="row-bold" row label="Dispatch" icon="➜" tone="constructive" bold onPress={() => presses++} />
          <Button id="row-danger" row label="Ignore" icon="×" tone="destructive" onPress={() => presses++} />
          <Button id="row-clicked" row label="Go" onPress={() => presses++} />
        </box>
      ),
      { width: 60, height: 3 },
      { theme: palette },
    )
    try {
      await settle(1)
      const check = view.renderer.root.findDescendantById("row-check") as BoxRenderable
      const bold = view.renderer.root.findDescendantById("row-bold") as BoxRenderable
      const danger = view.renderer.root.findDescendantById("row-danger")
      const go = view.renderer.root.findDescendantById("row-clicked")
      expect(check.height).toBe(1)
      expect(check.border).toBeFalsy()
      expect(bold.height).toBe(1)
      expect(danger).toBeDefined()
      // Success tone resolves to the semantic "ok" color.
      const ok = RGBA.fromHex(role(palette as never, "ok")).toString()
      const checkText = check.getChildren()[0] as unknown as { fg: unknown }
      expect(checkText.fg?.toString()).toBe(ok)
      await view.mockMouse.click(go!.x + 1, go.y)
      expect(presses).toBe(1)
      go!.focus()
      view.mockInput.pressKey("RETURN")
      expect(presses).toBe(2)
    } finally {
      view.renderer.destroy()
    }
  })
