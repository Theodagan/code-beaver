import type { Plugin } from "@opencode/plugin"
import { reportSchema, text } from "../../../schema.mjs"
import { immediateQueue, type RequestQueue } from "../../main/request-queue.ts"
import { jsonObject as objectInput } from "./json-rpc.ts"
import type { CheckoutContext, createFindingsService } from "../../modules/findings/api.ts"
import type { createReviewService } from "../../modules/reviews/api.ts"
import type { createFindingCheckService } from "../../modules/findings/api.ts"
import { createDeferredIssueTool } from "./deferred-issue-tool.mjs"
import { ToolDispatchError, type createDispatchService } from "../../modules/dispatch/api.ts"

import type { Explainer } from "../../contracts/explainer"
export type { Explainer } from "../../contracts/explainer"

export async function registerReviewTools(
  ctx: Plugin.Context,
  services: {
    reviews: ReturnType<typeof createReviewService>
    /** Native server rendering, backed by the same checkout store as the other services. */
    explainer?: Explainer
    findings: ReturnType<typeof createFindingsService>
    checks: ReturnType<typeof createFindingCheckService>
    assertSession: (sessionID: string) => Promise<CheckoutContext>
    changed: (sessionID: string) => Promise<unknown>
    queue?: RequestQueue
    /** Present: registers the model-callable `dispatch` tool. */
    dispatch?: ReturnType<typeof createDispatchService>
  },
) {
  const { reviews, findings, checks, assertSession, changed } = services
  const queue = services.queue ?? immediateQueue
  return ctx.tool.transform((editor) => {
    editor.add(createDeferredIssueTool(ctx.location.directory))
    // `dispatch` stays outside the serial queue: a waiting call lasts as long as its child and
    // would otherwise block every other Code Beaver tool and RPC. It touches no checkout state.
    if (services.dispatch) editor.add(dispatchTool(ctx, services.dispatch, assertSession))
    // Agent tool calls join the same serial queue as RPCs: one request at a time, fresh state.
    const add = ((tool: Parameters<typeof editor.add>[0]) =>
      editor.add({
        ...tool,
        execute: (...args: Parameters<typeof tool.execute>) =>
          queue.run("normal", () => (tool.execute as (...input: unknown[]) => unknown)(...args)),
      } as typeof tool)) as typeof editor.add
    add({
      name: "code_beaver_resolve",
      description:
        "Report an integrated finding as resolved after the implementing work landed in this checkout. Reports the caller's own attribution; it is not reviewer verification, not task completion alone, and cannot override ignored/deferred user dispositions. Read current scope, epoch and versions first; inspect every per-finding result and disclose any that were rejected.",
      input: objectInput({
        expectedCheckoutId: text,
        expectedEpoch: { type: "integer", minimum: 0 },
        actionID: text,
        findings: {
          type: "array",
          minItems: 1,
          items: objectInput({ findingId: text, expectedVersion: { type: "integer", minimum: 1 } }),
        },
      }),
      async execute(raw, context) {
        const result = await findings.reportResolved(
          await assertSession(context.sessionID),
          raw as Parameters<typeof findings.reportResolved>[1],
          `${context.agent} (${context.sessionID})`,
        )
        await changed(context.sessionID)
        return { content: JSON.stringify(result) }
      },
    })
    add({
      name: "code_beaver_findings_get",
      description: "Read checkout-wide retained findings, IDs, states and captured reviews; never launches model work.",
      input: objectInput({}),
      async execute(_, context) {
        return { content: JSON.stringify(await findings.get(await assertSession(context.sessionID))) }
      },
    })
    add({
      name: "code_beaver_review_source",
      description: "Read the exact immutable captured source for a review request.",
      input: objectInput({ requestID: text }),
      async execute(raw, context) {
        const input = raw as { requestID: string }
        return {
          content: JSON.stringify(
            await reviews.readSource(await assertSession(context.sessionID), input.requestID, context.sessionID),
          ),
        }
      },
    })
    add({
      name: "code_beaver_review_capture",
      description:
        'Freeze a review scope before analysis. Scope "snapshot" is a no-diff review of the code exactly as it is now: no paths, patch or baseline are captured (any paths are ignored); inspect the files you need and publish findings on any existing file. Without requestID (a review asked for in chat) it reserves a request for this session; returns requestID and sourceFingerprint.',
      input: objectInput(
        {
          requestID: text,
          scope: { enum: ["all-vs-base", "uncommitted", "committed-vs-base", "range", "snapshot"] },
          range: text,
          paths: { type: "array", minItems: 1, items: text },
        },
        ["scope"],
      ),
      async execute(raw, context) {
        const input = raw as Parameters<typeof reviews.capture>[2]
        const result = await reviews.capture(await assertSession(context.sessionID), context.sessionID, input)
        await changed(context.sessionID)
        return { content: JSON.stringify(result) }
      },
    })
    add({
      name: "code_beaver_review_publish",
      description:
        'Publish complete captured-review evidence. Requires requestID and exact sourceFingerprint from capture before analysis. Returns a compact digest by default; presentation "detailed" is explicit opt-in.',
      input: objectInput(
        {
          kind: { const: "review" },
          requestID: text,
          sourceFingerprint: text,
          report: reportSchema,
          patches: { type: "object", additionalProperties: text },
          presentation: { enum: ["digest", "detailed"] },
          expectedCheckoutId: text,
          expectedEpoch: { type: "integer", minimum: 0 },
        },
        ["requestID", "sourceFingerprint", "report"],
      ),
      async execute(raw, context) {
        const input = raw as Parameters<typeof reviews.publish>[2]
        const result = await reviews.publish(await assertSession(context.sessionID), context.sessionID, input)
        await changed(result.sourceSessionId)
        if (result.sourceSessionId !== context.sessionID)
          await ctx.session.synthetic({
            sessionID: result.sourceSessionId,
            text: `Code Beaver review completed (${result.ids.join(", ") || "no findings"}).\n\n${result.report}`,
          })
        return {
          content: `Review recorded (${result.ids.join(", ") || "no findings"}). Use this Markdown verbatim:\n\n${result.report}`,
        }
      },
    })
    if (services.explainer) {
      const explainer = services.explainer
      add({
        name: "code_beaver_explain_prepare",
        description:
          "Prepare a fresh finding Explain request after an explicit user request. Returns a requestID bound to the finding and current checkout source; investigate before publishing. Does not publish or launch a viewer.",
        input: objectInput({ findingId: text }),
        async execute(raw, context) {
          const checkout = await assertSession(context.sessionID)
          return {
            content: await explainer.brief(checkout.canonicalDirectory, (raw as { findingId: string }).findingId),
          }
        },
      })
      add({
        name: "code_beaver_explain_publish",
        description:
          "Publish a visual explainer for a Code Beaver finding: frames pointing at real source lines, an optional flowchart, sequence, fix sketch and reproduction steps. The server reads actual source and renders the selected native output formats. Call it after investigating, as the explainer brief describes. Read-only for source files.",
        input: objectInput({ requestID: text, findingId: text, spec: { type: "object", additionalProperties: true } }),
        async execute(raw, context) {
          const input = raw as { requestID: string; findingId: string; spec: Record<string, unknown> }
          const checkout = await assertSession(context.sessionID)
          const result = await explainer.publish(
            checkout.canonicalDirectory,
            input.findingId,
            input.spec,
            String(context.agent ?? "agent"),
            input.requestID,
          )
          await changed(context.sessionID)
          return { content: `Explainer published for ${input.findingId}: ${JSON.stringify(result.outputs)}` }
        },
      })
    }
  })
}

type DispatchToolInput = {
  worker?: string
  prompt?: string
  description: string
  model?: string
  backend?: "opencode" | "orca"
  run?: string
  resources?: string[]
  wait?: boolean
}

/**
 * Sends one task to a worker subagent in a plugin-owned child session; the parent chat gets the
 * host's native completion notice. `backend: "orca"` is a read-only inline view of an Orca Run's
 * tasks instead: it polls, refreshes the call's live title on change, and returns when they settle.
 */
function dispatchTool(
  ctx: Plugin.Context,
  dispatch: ReturnType<typeof createDispatchService>,
  assertSession: (sessionID: string) => Promise<CheckoutContext>,
) {
  return {
    name: "dispatch",
    description:
      "Send one task to a worker subagent in its own child session (fresh context). wait:false (default) returns { childID } at once and the chat shows a notice when it finishes; wait:true returns the worker's final text (capped). model is provider/model and must be an allowed dispatch model; a worker that pins its own model refuses a different one. Calls sharing a resources key never run at the same time. backend:\"orca\" instead watches an Orca Run's tasks (run optional) and returns when they settle; it starts nothing.",
    input: objectInput(
      {
        worker: text,
        prompt: text,
        description: { type: "string", minLength: 1, maxLength: 80 },
        model: text,
        backend: { enum: ["opencode", "orca"] },
        run: text,
        resources: { type: "array", items: text, maxItems: 32 },
        wait: { type: "boolean" },
      },
      ["description"],
    ),
    async execute(
      raw: unknown,
      context: {
        sessionID: string
        agent: string
        messageID: string
        id: string
        signal: AbortSignal
        progress: (update: Record<string, unknown>) => Promise<void>
      },
    ) {
      const input = raw as DispatchToolInput
      const progress = (title: string) => context.progress({ title })
      if (input.backend === "orca") {
        const result = await dispatch.watch({
          ...(input.run ? { run: input.run } : {}),
          description: input.description,
          signal: context.signal,
          progress,
        })
        return { content: JSON.stringify(result) }
      }
      if (!input.worker || !input.prompt)
        return { content: JSON.stringify({ status: "refused", error: "worker and prompt are required" }) }
      const scoped = await assertSession(context.sessionID).catch(() => undefined)
      const permission = (ctx as { permission?: { assert?: (input: unknown) => Promise<void> } }).permission
      try {
        const result = await dispatch.tool(scoped, {
          sessionID: context.sessionID,
          caller: String(context.agent),
          worker: input.worker,
          prompt: input.prompt,
          description: input.description,
          ...(input.model ? { model: input.model } : {}),
          ...(input.resources ? { resources: input.resources } : {}),
          wait: input.wait === true,
          signal: context.signal,
          progress,
          permit: async (worker) => {
            if (typeof permission?.assert !== "function") return
            await permission.assert({
              sessionID: context.sessionID,
              agent: context.agent,
              action: "subagent",
              resources: [worker],
              source: { type: "tool", messageID: context.messageID, id: context.id },
            })
          },
        })
        return { content: JSON.stringify(result) }
      } catch (cause) {
        if (cause instanceof ToolDispatchError)
          return { content: JSON.stringify({ status: "refused", code: cause.code, error: cause.message }) }
        throw cause
      }
    },
  } as unknown as Parameters<Parameters<Plugin.Context["tool"]["transform"]>[0]>[0]["add"] extends (
    tool: infer T,
  ) => void
    ? T
    : never
}
