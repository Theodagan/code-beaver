import type { Context } from "@opencode/plugin/tui/context"
import { notify } from "./kit.ts"

/** How the finding context reached the user: composer append, session injection, or clipboard. */
export type ContextDelivery = "prompt" | "session" | "clipboard" | "failed"

type NotifyTarget = Parameters<typeof notify>[0]
type TransportContext = NotifyTarget &
  Pick<Context, "client" | "renderer"> & {
    ui?: Context["ui"] & { prompt?: { append?: (text: string) => Promise<boolean | unknown> } }
  }

/**
 * Hands the finding resume to the user through the documented transports, in order:
 * `context.ui.prompt.append(text)` (the TUI plugin API for the prompt composer),
 * `session.prompt` with `noReply: true` (contact without an AI reply), then the
 * terminal-standard OSC52 clipboard copy on the renderer. Never submits a prompt and
 * never opens a dialog: the user composes and sends.
 */
export async function deliverContext(
  ctx: TransportContext,
  input: { sessionID: string; findingId: string; text: string },
): Promise<ContextDelivery> {
  const append = (ctx.ui as TransportContext["ui"] | undefined)?.prompt?.append
  if (typeof append === "function") {
    try {
      const result = await append(input.text)
      if (result !== false) {
        notify(ctx, {
          message: `Added finding ${input.findingId} to the prompt: complete your message and send`,
          variant: "info",
        })
        return "prompt"
      }
    } catch {
      /* next transport */
    }
  }
  const client = ctx.client as unknown as {
    session?: { prompt?: (payload: Record<string, unknown>) => Promise<unknown> }
  }
  const prompt = client?.session?.prompt
  if (typeof prompt === "function" && input.sessionID) {
    try {
      await prompt({
        path: { id: input.sessionID },
        body: { noReply: true, parts: [{ type: "text", text: input.text }] },
      })
      notify(ctx, {
        message: `Added finding ${input.findingId} as context: it is in your session, reply on top of it`,
        variant: "info",
      })
      return "session"
    } catch {
      /* next transport */
    }
  }
  try {
    const copied = ctx.renderer.copyToClipboardOSC52(input.text)
    if (copied) {
      notify(ctx, {
        message: `Finding ${input.findingId} context copied: paste it into your prompt`,
        variant: "info",
      })
      return "clipboard"
    }
    notify(ctx, {
      message: `Finding ${input.findingId} context could not be copied; copy it from the detail view`,
      variant: "warning",
    })
  } catch {
    notify(ctx, {
      message: `Finding ${input.findingId} context could not be delivered; copy it from the detail view`,
      variant: "warning",
    })
  }
  return "failed"
}
