import { expect, test } from "bun:test"
import { deliverContext } from "../src/ui/shared/context-transport"

/** No TUI mount: a bare context shape exercises the transport chain directly. */
function harness(updates: {
  append?: (text: string) => Promise<boolean>
  prompt?: (payload: Record<string, unknown>) => Promise<unknown>
  clipboard?: () => boolean
}) {
  const clipboardCalls: string[] = []
  const appends: string[] = []
  const prompts: Record<string, unknown>[] = []
  const toasts: { message?: string; variant?: string }[] = []
  const ctx = {
    client: {
      ...(updates.prompt
        ? {
            session: {
              prompt: async (payload: Record<string, unknown>) => {
                prompts.push(payload)
                return updates.prompt!(payload)
              },
            },
          }
        : {}),
    },
    renderer: {
      copyToClipboardOSC52: (text: string) => {
        clipboardCalls.push(text)
        return updates.clipboard ? updates.clipboard() : true
      },
    },
    ui: {
      toast: { show: (toast: { message?: string; variant?: string }) => toasts.push(toast) },
      ...(updates.append
        ? {
            prompt: {
              append: (text: string) => {
                appends.push(text)
                return updates.append!(text)
              },
            },
          }
        : {}),
    },
  } as never
  const session = { sessionID: "parent", findingId: "CB-0005", text: "RESUME" }
  return { deliver: () => deliverContext(ctx, session), appends, prompts, clipboardCalls, toasts }
}

test("the documented context.ui.prompt.append transport fills the prompt composer first", async () => {
  const h = harness({
    append: async () => true,
    prompt: () => {
      throw new Error("must not be called")
    },
  })
  expect(await h.deliver()).toBe("prompt")
  expect(h.appends).toEqual(["RESUME"])
  expect(h.toasts[0]?.variant).toBe("info")
})

test("absent composer support falls through to the noReply session injection", async () => {
  const h = harness({
    prompt: async (payload) => payload,
  })
  expect(await h.deliver()).toBe("session")
  const payload = h.prompts[0] as { path: { id: string }; body: Record<string, unknown> }
  expect(payload.path).toEqual({ id: "parent" })
  expect(payload.body.noReply).toBe(true)
  expect(JSON.stringify(payload.body.parts)).toContain("RESUME")
})

test("a false or failing append result falls through instead of claiming success", async () => {
  const refused = harness({ append: async () => false, prompt: async (payload) => payload })
  expect(await refused.deliver()).toBe("session")
  const broken = harness({
    append: async () => {
      throw new Error("no")
    },
    prompt: async (payload) => payload,
  })
  expect(await broken.deliver()).toBe("session")
})

test("without composer or injection support the terminal-standard clipboard copy runs", async () => {
  const h = harness({})
  expect(await h.deliver()).toBe("clipboard")
  expect(h.clipboardCalls).toEqual(["RESUME"])
  expect(h.toasts[0]?.variant).toBe("info")
})

test("a refusing terminal ends in a warning toast and no dialog", async () => {
  const h = harness({ clipboard: () => false })
  expect(await h.deliver()).toBe("failed")
  expect(h.toasts[0]?.variant).toBe("warning")
})
