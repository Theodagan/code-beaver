/** @jsxImportSource @opentui/solid */
// What the panel shell shares with the views it frames. The shell (ReviewPanel) owns the one
// header with the expand / reduce toggle and the close button, so no view draws its own.
import { createContext } from "solid-js"

export interface PanelHost {
  /** The panel is the expanded (fullscreen) workspace. */
  workspace(): boolean
  toggle(): void
}

export const PanelHostContext = createContext<PanelHost>()

export const EXPAND_LABEL = "⇱ Expand"
export const COLLAPSE_LABEL = "⇲ Reduce"
