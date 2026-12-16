/** @jsxImportSource @opentui/solid */
// Prompt slash commands and palette entries that open the panel, wherever focus is. A keymap
// layer needs the host's Keymap.Provider, so it is registered from a mounted component (the
// sidebar slot), never from the plugin's setup.
import { usePlugin } from "@opencode/plugin/tui"
import type { SidebarController } from "./sidebar/types"

export function CodeBeaverCommands(props: { controller: SidebarController }) {
  const ctx = usePlugin()
  ctx.keymap?.layer?.(() => ({
    commands: [
      {
        id: "code-beaver.settings",
        title: "Code Beaver: settings",
        description: "Reviewer, base, default dispatch target, display and data maintenance",
        group: "Settings",
        palette: true,
        slash: { name: "cb-settings", aliases: ["code-beaver-settings"] },
        run: () => props.controller.more("settings"),
      },
      {
        id: "code-beaver.review",
        title: "Code Beaver: new review",
        group: "Code Beaver",
        palette: true,
        slash: { name: "cb-review" },
        run: () => props.controller.showLauncher(),
      },
      {
        id: "code-beaver.panel",
        title: "Code Beaver: open the review panel",
        group: "Code Beaver",
        palette: true,
        slash: { name: "cb-panel", aliases: ["code-beaver-panel"] },
        run: () => props.controller.openPanel(),
      },
      {
        id: "code-beaver.workspace",
        title: "Code Beaver: open the full-size workspace",
        group: "Code Beaver",
        palette: true,
        slash: { name: "cb-workspace", aliases: ["code-beaver-workspace"] },
        run: () => props.controller.openWorkspace(),
      },
    ],
  }))
  return null
}
