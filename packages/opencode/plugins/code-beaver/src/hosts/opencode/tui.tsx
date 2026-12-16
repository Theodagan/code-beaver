/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui"
import { createEffect, createMemo, createRoot, createSignal, untrack } from "solid-js"
// Namespace-qualified control flow stays bound to the host's Solid singleton,
// rather than being treated as an implicit renderer-provided JSX built-in.
import * as Solid from "solid-js"
import { createWorkspaceController } from "../../ui/state/workspace-controller.ts"
import { CodeBeaverCommands } from "../../ui/commands.tsx"
import { Sidebar } from "../../ui/sidebar/Sidebar.tsx"
import { ReviewPanel } from "../../ui/panel/ReviewPanel.tsx"
import { sessionRpc, settingsResponse, workspaceRpc, type SettingsResponse } from "../../ui/state/rpc-client.ts"
import { displayPreferences } from "../../ui/state/review-presentation.ts"
import { createCodeBeaverApp, PANEL_NAME } from "../../ui/app.tsx"

export function createCodeBeaverV2Tui() {
  return Plugin.define({
    id: "code-beaver-tui",
    setup(ctx) {
      const rpc = sessionRpc(ctx)
      let disposeRoot = () => {}
      const workspace = createRoot((dispose) => {
        disposeRoot = dispose
        return createWorkspaceController(workspaceRpc(rpc))
      })
      const [settings, setSettings] = createSignal<SettingsResponse>()
      const [display, setDisplay] = createSignal(displayPreferences())
      let settingsRead = 0
      let settingsSession: string | undefined
      async function refreshSettings() {
        const sessionID = workspace.sessionID()
        const read = ++settingsRead
        if (settingsSession !== sessionID) {
          settingsSession = sessionID
          setSettings(undefined)
          setDisplay(displayPreferences())
        }
        if (!sessionID) return
        try {
          const next = settingsResponse(await rpc["settings.get"]({ sessionID }))
          if (read === settingsRead && workspace.sessionID() === sessionID) {
            setSettings(next)
            setDisplay(displayPreferences(workspace.snapshot()?.settings ?? next.settings))
          }
        } catch {
          if (read === settingsRead) setSettings(undefined)
        }
      }
      const app = createCodeBeaverApp(ctx, rpc as never, workspace, {
        display,
        settings,
        refreshSettings,
      })
      const stopRoute = createRoot((dispose) => {
        let previousBase: string | undefined
        createEffect(() => {
          const state = workspace.snapshot()
          if (!state?.settings) return
          setDisplay(displayPreferences(state.settings))
          const base = state.settings.base
          // A sibling's base change is in the state; only a cleared base needs the resolved default again.
          if (!base && previousBase) void refreshSettings()
          previousBase = base
        })
        // The host's route is a store that is updated in place: current() keeps returning the
        // same object, so its fields must be read in tracked scope or navigation is missed
        // (a TUI opened on home never mounts the section once a session is opened).
        const routeSession = createMemo(() => {
          const route = ctx.ui.router.current()
          return route.type === "session" ? route.sessionID : undefined
        })
        // The session can move to another directory or worktree without the route changing.
        const sessionDirectory = createMemo(() => {
          const sessionID = routeSession()
          if (!sessionID) return undefined
          try {
            return ctx.data.session.get(sessionID)?.location?.directory
          } catch {
            return undefined
          }
        })
        let lastDirectory: string | undefined
        createEffect(() => {
          const directory = sessionDirectory()
          untrack(() => {
            const previous = lastDirectory
            lastDirectory = directory
            if (previous && directory && previous !== directory && routeSession() === workspace.sessionID()) {
              app.onNavigate()
              workspace.rescope()
              void refreshSettings()
            }
          })
        })
        createEffect(() => {
          const sessionID = routeSession()
          untrack(() => {
            if (sessionID !== workspace.sessionID()) app.onNavigate()
            workspace.navigate(sessionID)
            void refreshSettings()
          })
        })
        return dispose
      })
      let updatesDisposed = false
      let updateFlight = false
      let updatePending = false
      async function drainUpdates() {
        if (updateFlight) return
        updateFlight = true
        try {
          while (updatePending && !updatesDisposed) {
            updatePending = false
            await workspace.refresh()
          }
        } finally {
          updateFlight = false
        }
      }
      const stopUpdates = rpc.events.on("state.changed", (event) => {
        const payload = event.data as { sessionID?: string; checkoutId?: string }
        const state = workspace.snapshot()
        if (!workspace.sessionID() || !payload) return
        // New emitters identify the checkout, including unseen sibling sessions,
        // worker outcomes and retention sweeps. Old emitters are session-local.
        if (
          payload.checkoutId && state?.checkoutId
            ? payload.checkoutId !== state?.checkoutId
            : payload.sessionID !== workspace.sessionID()
        )
          return
        updatePending = true
        queueMicrotask(() => {
          void drainUpdates()
        })
      })
      // Git branch changes need not emit a session event. Re-resolve without launching work.
      const scopePoll = setInterval(() => {
        if (!updatesDisposed && workspace.sessionID()) {
          updatePending = true
          void drainUpdates()
        }
      }, 5000)
      ;(scopePoll as { unref?: () => void }).unref?.()
      const sidebar = ctx.ui.slot({
        append: "sidebar.content",
        render: (input) => (
          <Solid.Show when={workspace.sessionID() === input.sessionID}>
            <CodeBeaverCommands controller={app.sidebar} />
            <Sidebar controller={app.sidebar} menus={ctx.options?.menus === "dialog" ? "dialog" : "overlay"} />
          </Solid.Show>
        ),
      })
      const panel = ctx.ui.slot({
        append: "session.panel",
        render: (input) => (
          <Solid.Show when={input.name === PANEL_NAME && workspace.sessionID() === input.sessionID}>
            <ReviewPanel controller={app.panel} sidebar={app.sidebar} panel={input} />
          </Solid.Show>
        ),
      })

      return () => {
        updatesDisposed = true
        clearInterval(scopePoll)
        settingsRead += 1
        stopUpdates()
        stopRoute()
        sidebar()
        panel()
        app.dispose()
        workspace.dispose()
        disposeRoot()
      }
    },
  })
}

export default createCodeBeaverV2Tui()
