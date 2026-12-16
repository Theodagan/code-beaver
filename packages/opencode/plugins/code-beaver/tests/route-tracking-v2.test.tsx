/** @jsxImportSource @opentui/solid */
// Regression: the host router's current() returns one store object that is updated in place.
// A TUI opened on home must still mount the sidebar section once a session is opened, and
// again after the plugin is disabled and re-enabled.
import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { PluginContextProvider } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import type { JSX } from "@opentui/solid"
import { createStore, reconcile } from "solid-js/store"
import { createCodeBeaverV2Tui } from "../src/hosts/opencode/tui"
import { theme } from "./native-theme"

type Route = { type: "home" } | { type: "session"; sessionID: string }

function harness() {
  const [route, setRoute] = createStore<Route>({ type: "home" })
  const reads: string[] = []
  const rpc = new Proxy(
    { events: { on: () => () => {} } },
    {
      get(target, key: string) {
        if (key === "events") return target.events
        return async (input: { sessionID: string }) => {
          reads.push(`${key}:${input.sessionID}`)
          if (key === "state.get") return { revision: 0, checkoutId: "c1", findings: [], reviews: [], dispatches: [] }
          if (key === "settings.get") return { revision: 0, settings: {}, resolvedBase: "main", reviewers: [] }
          return {}
        }
      },
    },
  )
  const claims = new Set<{ append?: string; render: (input: { sessionID: string }) => JSX.Element }>()
  const ctx = {
    theme,
    data: { session: { get: (id: string) => ({ id, location: { directory: "/work/checkout" } }) } },
    client: { rpc: () => rpc },
    keymap: { layer() {} },
    ui: {
      // Same object every call, like the host's route store.
      router: { current: () => route },
      panel: { open() {} },
      toast: { show() {} },
      dialog: {},
      slot: (claim: { append?: string; render: (input: { sessionID: string }) => JSX.Element }) => {
        claims.add(claim)
        return () => claims.delete(claim)
      },
    },
  } as unknown as Context
  const sidebar = () => [...claims].find((claim) => claim.append === "sidebar.content")
  return {
    ctx,
    reads,
    claims,
    open: (sessionID: string) => setRoute(reconcile({ type: "session", sessionID } as Route)),
    home: () => setRoute(reconcile({ type: "home" } as Route)),
    async mount(sessionID: string) {
      const claim = sidebar()
      expect(claim).toBeDefined()
      const view = await testRender(
        () => <PluginContextProvider value={ctx}>{claim!.render({ sessionID })}</PluginContextProvider>,
        { width: 40, height: 30 },
      )
      await Bun.sleep(0)
      await view.renderOnce()
      return view
    },
  }
}

test("a TUI started on home mounts the section when a session opens and when it switches", async () => {
  const host = harness()
  const dispose = (await createCodeBeaverV2Tui().setup(host.ctx)) as () => void
  try {
    expect(host.reads).toEqual([])
    host.open("ses_a")
    const first = await host.mount("ses_a")
    expect(host.reads).toContain("state.get:ses_a")
    expect(first.captureCharFrame()).toMatch(/▼ (•ᴥ• )?Code Beaver/)
    first.renderer.destroy()

    host.open("ses_b")
    const second = await host.mount("ses_b")
    expect(host.reads).toContain("state.get:ses_b")
    expect(second.captureCharFrame()).toMatch(/▼ (•ᴥ• )?Code Beaver/)
    second.renderer.destroy()
  } finally {
    dispose()
  }
})

test("disabling and re-enabling the plugin on home restores the section in the next session", async () => {
  const host = harness()
  const plugin = createCodeBeaverV2Tui()
  const first = (await plugin.setup(host.ctx)) as () => void
  first()
  expect(host.claims.size).toBe(0)

  const second = (await plugin.setup(host.ctx)) as () => void
  try {
    host.open("ses_c")
    const view = await host.mount("ses_c")
    expect(host.reads).toContain("state.get:ses_c")
    expect(view.captureCharFrame()).toMatch(/▼ (•ᴥ• )?Code Beaver/)
    view.renderer.destroy()
  } finally {
    second()
  }
})
