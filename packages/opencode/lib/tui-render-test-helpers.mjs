// Test-only shared fixtures for real-renderer TUI suites. One dark palette plus a light
// variant cover the Plannotator, Sherlock, and Brief Me suites; locateLabel/clickLabel
// find a rendered label and click its first character. Suites keep their own mounts,
// contexts, assertions, and flush/render policies.

export const theme = {
  background: { base: "#101010", action: { primary: { base: "#4fc1ff" } } },
  text: {
    base: "#e0e0e0",
    muted: "#707070",
    action: { primary: { base: "#001018" } },
    feedback: { success: { base: "#5fd35f" }, error: { base: "#ff5555" }, warning: { base: "#ffd700" }, info: { base: "#4fc1ff" } },
  },
  border: { base: "#555555" },
}

export const lightTheme = {
  ...theme,
  background: { ...theme.background, base: "#ffffff" },
  text: { ...theme.text, base: "#101010", muted: "#555555" },
}

// First rendered line containing the label, and where its first character sits.
export function locateLabel(setup, label) {
  const lines = setup.captureCharFrame().split("\n")
  const y = lines.findIndex((line) => line.includes(label))
  if (y < 0) throw new Error(`Missing ${label}:\n${setup.captureCharFrame()}`)
  return { x: lines[y].indexOf(label), y }
}

// Clicks the label's first character; flush and re-render rounds stay with the caller.
export async function clickLabel(setup, label) {
  const { x, y } = locateLabel(setup, label)
  await setup.mockMouse.click(x, y)
}
