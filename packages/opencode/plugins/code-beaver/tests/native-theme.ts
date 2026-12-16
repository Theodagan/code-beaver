// Plugin-local fixture: shared plugin tests deliberately keep their old palette.
// Distinct state and dialog colors catch base-only/inverted-token styling.
import { theme as dark, lightTheme as light } from "../../../lib/tui-render-test-helpers.mjs"

function color(base, values) {
  const all = { base, hovered: base, focused: base, pressed: base, selected: base, disabled: base, ...values }
  return {
    ...all,
    state: (states = {}) => {
      const key = ["disabled", "pressed", "focused", "hovered", "selected"].find((key) => states[key])
      return all[key ?? "base"]
    },
  }
}

function nativeTheme(palette, isLight = false, dialog = false) {
  const background = dialog ? (isLight ? "#e6e6e6" : "#202020") : palette.background.base
  const foreground = isLight ? "#202020" : "#eeeeee"
  const textAction = color(foreground, {
    hovered: "#12abef",
    focused: "#20ccbb",
    pressed: "#eecc22",
    selected: "#dd44ee",
    disabled: "#767676",
  })
  const bgAction = color(background, {
    hovered: "#234567",
    focused: "#345678",
    pressed: "#456789",
    selected: "#56789a",
    disabled: background,
  })
  const value = {
    ...palette,
    text: {
      ...palette.text,
      base: foreground,
      faint: isLight ? "#686868" : "#929292",
      action: {
        primary: textAction,
        secondary: {
          ...textAction,
          base: palette.text.muted,
          state: (states = {}) => (Object.values(states).some(Boolean) ? textAction.state(states) : palette.text.muted),
        },
        destructive: color("#ff5555", {}),
      },
    },
    background: {
      ...palette.background,
      base: background,
      raised: { base: background, high: isLight ? "#cccccc" : "#303030", max: isLight ? "#bbbbbb" : "#404040" },
      action: { primary: bgAction, secondary: bgAction, destructive: bgAction },
    },
    markdown: { heading: isLight ? "#8844aa" : "#cc88ee" },
    scrollbar: { base: palette.text.muted },
    surface: (name) => (name === "dialog" ? nativeTheme(palette, isLight, true) : value),
  }
  return value
}

export const theme = nativeTheme(dark)
export const lightTheme = nativeTheme(light, true)
