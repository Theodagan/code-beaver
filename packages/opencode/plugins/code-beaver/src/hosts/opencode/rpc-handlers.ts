import type { Plugin } from "@opencode/plugin"
import { PrepareError } from "../../../prepare-error.mjs"
import { immediateQueue, type RequestQueue } from "../../main/request-queue.ts"
import { describeHandler } from "../../../../shared/kernel/contract.mjs"
import { codeBeaverV2Rpc } from "../../../contract/code-beaver.mjs"
import type { createDispatchService } from "../../modules/dispatch/api.ts"
import { resolveAgentRoles, agentEdits } from "../../modules/dispatch/api.ts"
import type { CheckoutContext, createDeferService, createFindingsService } from "../../modules/findings/api.ts"
import type { createMaintenanceService } from "../../modules/maintenance/api.ts"
import type { createPatchService } from "../../modules/patches/api.ts"
import type { createReportExportService } from "../../modules/presentations/api.ts"
import type { Explainer } from "./register-tools.ts"
import type { createReviewService, ReviewLaunchInput } from "../../modules/reviews/api.ts"
import type { createFindingCheckService, createCodeHistoryService } from "../../modules/findings/api.ts"

interface Services {
  history: ReturnType<typeof createCodeHistoryService>
  checks: ReturnType<typeof createFindingCheckService>
  findings: ReturnType<typeof createFindingsService>
  dispatch: ReturnType<typeof createDispatchService>
  patches: ReturnType<typeof createPatchService>
  defer: ReturnType<typeof createDeferService>
  explainer?: Explainer
  reports: ReturnType<typeof createReportExportService>
  reviews: ReturnType<typeof createReviewService>
  maintenance: ReturnType<typeof createMaintenanceService>
  assertSession: (sessionID: string) => Promise<CheckoutContext>
  changed: (sessionID: string) => Promise<unknown>
  /** Ends a review whose turn was stopped without the plugin seeing the event. */
  reconcile?: (sessionID: string) => Promise<unknown>
  /** One plugin-wide serial queue; absent in isolated tests. */
  queue?: RequestQueue
}

/** Stop-style requests jump ahead of waiting work; they never preempt a running job. */
const CONTROL_RPCS = new Set(["dispatch.cancel", "review.cancel", "maintenance.stop-legacy"])

export function registerRpcHandlers(ctx: Plugin.Context, services: Services) {
  const { findings, dispatch, patches, defer, reports, reviews, maintenance, changed, reconcile } = services
  const queue = services.queue ?? immediateQueue
  const handlersFor = (assertSession: Services["assertSession"]) => {
    async function mutate<T>(sessionID: string, operation: (checkout: CheckoutContext) => Promise<T>, writes = false) {
      const checkout = await assertSession(sessionID)
      if (writes) await maintenance.assertLegacySettled(checkout)
      const result = await operation(checkout)
      await changed(sessionID)
      return result
    }
    const handlers = {
      describe: describeHandler(codeBeaverV2Rpc),
      "legacy.get": async (input: { sessionID: string }) =>
        maintenance.previousSession(await assertSession(input.sessionID), input.sessionID),
      "finding.history": async (input: { sessionID: string; findingId: string }) =>
        services.history.get(await assertSession(input.sessionID), input.findingId),
      "report.export": async (input: { sessionID: string; language?: "english" | "french"; reviewId?: string }) =>
        services.reports.export(await assertSession(input.sessionID), input),
      "findings.export": async (input: { sessionID: string; language?: "english" | "french"; findingIds: string[] }) =>
        services.reports.exportFindings(await assertSession(input.sessionID), input),
      "finding.check": async (input: { sessionID: string; actionID: string; findingId?: string; reviewId?: string }) =>
        mutate(input.sessionID, (checkout) => services.checks.start(checkout, input)),
      "state.get": async (input: { sessionID: string }) => {
        const checkout = await assertSession(input.sessionID)
        await reconcile?.(input.sessionID)
        return findings.get(checkout)
      },
      "review.preview": async (input: Omit<ReviewLaunchInput, "actionID">) =>
        reviews.preview(await assertSession(input.sessionID), input),
      "review.start": async (input: ReviewLaunchInput) =>
        mutate(input.sessionID, (checkout) => reviews.start(checkout, input)),
      "review.rename": async (input: { sessionID: string; expectedRevision: number; reviewId: string; name: string }) =>
        mutate(input.sessionID, (checkout) => reviews.manage(checkout, input)),
      "review.dissolve": async (input: { sessionID: string; expectedRevision: number; reviewId: string }) =>
        mutate(input.sessionID, (checkout) => reviews.manage(checkout, { ...input, dissolve: true })),
      // The sidebar's one-click "✓" on a review card: resolve every finding still open in it (the
      // same user-reported, server-attributed path as finding.resolve), then dissolve the review.
      "review.resolveAndDissolve": async (input: {
        sessionID: string
        expectedRevision: number
        reviewId: string
        actionID: string
      }) =>
        mutate(
          input.sessionID,
          async (checkout) => {
            const state = await findings.get(checkout)
            if (state.revision !== input.expectedRevision) throw new Error("Review changed; refresh and try again")
            const review = state.reviews.find((item) => item.id === input.reviewId)
            if (!review) throw new Error("Review expired or unavailable")
            const openIds = review.summary.findingIds.filter(
              (id) => state.findings.find((item) => item.id === id)?.state === "open",
            )
            if (openIds.length) {
              const targets = openIds.map((id) => {
                const finding = state.findings.find((item) => item.id === id)!
                return { findingId: finding.id, expectedVersion: finding.version }
              })
              await findings.reportResolved(
                checkout,
                {
                  expectedCheckoutId: checkout.checkoutId,
                  expectedEpoch: checkout.expectedEpoch ?? state.epoch ?? 0,
                  actionID: input.actionID,
                  findings: targets,
                },
                "user",
                "Marked resolved when the review was closed out",
              )
            }
            const fresh = await findings.get(checkout)
            return reviews.manage(checkout, {
              reviewId: input.reviewId,
              expectedRevision: fresh.revision,
              dissolve: true,
            })
          },
          true,
        ),
      "review.cancel": async (input: { sessionID: string; requestID: string; confirmed: true }) =>
        mutate(input.sessionID, (checkout) =>
          reviews.cancel(checkout, input.sessionID, input.requestID, input.confirmed),
        ),
      // Explicit user action: server-derived attribution, agent-independent
      // manual resolution fallback.
      "finding.resolve": async (input: {
        sessionID: string
        findingId: string
        expectedVersion: number
        actionID: string
        reason?: string
        expectedCheckoutId: string
        expectedEpoch: number
      }) =>
        mutate(input.sessionID, (checkout) =>
          findings.reportResolved(
            checkout,
            {
              expectedCheckoutId: input.expectedCheckoutId ?? checkout.checkoutId,
              expectedEpoch: input.expectedEpoch ?? checkout.expectedEpoch ?? 0,
              actionID: input.actionID,
              findings: [{ findingId: input.findingId, expectedVersion: input.expectedVersion }],
            },
            "user",
            input.reason
              ? `User-reported resolution: ${input.reason}`
              : "User-reported resolution; not reviewer-checked",
          ),
        ),
      "finding.directive": async (input: {
        sessionID: string
        expectedRevision: number
        expectedEpoch?: number
        findingId: string
        kind: "proposed" | "custom"
        text: string
      }) =>
        mutate(input.sessionID, (checkout) =>
          findings.setDirective(
            checkout,
            input.findingId,
            input.expectedRevision,
            { kind: input.kind, text: input.text },
            input.expectedEpoch,
          ),
        ),
      "finding.disposition": async (input: {
        sessionID: string
        expectedRevision: number
        findingId: string
        expectedVersion: number
        state: "ignored" | "open"
        reason?: string
      }) =>
        mutate(input.sessionID, (checkout) =>
          findings.disposition(checkout, input.expectedRevision, input, { actor: "user", at: Date.now() }),
        ),
      "finding.defer": async (input: Parameters<typeof defer.defer>[1]) =>
        mutate(input.sessionID, (checkout) => defer.defer(checkout, input), true),
      "finding.fixChoice": async (input: {
        sessionID: string
        findingId: string
        choice: "recommended" | "steering"
        expectedVersion: number
      }) => mutate(input.sessionID, (checkout) => findings.setFixChoice(checkout, input)),
      // Starts one child session per finding on the spot; posts nothing in the chat but the host's notice.
      "dispatch.send": async (input: Parameters<typeof dispatch.send>[1] & { sessionID: string }) =>
        mutate(input.sessionID, (checkout) => dispatch.send(checkout, input), true),
      // Plan only: switches this chat to Plan and delivers the packet invisibly. No child session.
      "dispatch.sendPlan": async (input: Parameters<typeof dispatch.sendPlan>[1] & { sessionID: string }) =>
        mutate(input.sessionID, (checkout) => dispatch.sendPlan(checkout, input), true),
      "dispatch.cancel": async (input: Parameters<typeof dispatch.cancel>[1] & { sessionID: string }) =>
        mutate(input.sessionID, (checkout) => dispatch.cancel(checkout, input), true),
      "dispatch.model": async (input: { sessionID: string; agent: string }) => {
        await assertSession(input.sessionID)
        return dispatch.model(input)
      },
      // Every model the dispatch sheet's picker can offer, settings-restricted.
      "dispatch.models": async (input: { sessionID: string }) => dispatch.models(await assertSession(input.sessionID)),
      "dispatch.status": async (input: { sessionID: string }) => dispatch.status(await assertSession(input.sessionID)),
      "git.refs": async (input: { sessionID: string }) => reviews.gitRefs(await assertSession(input.sessionID)),
      "patch.preview": async (input: { sessionID: string; findingId: string }) =>
        patches.preview(await assertSession(input.sessionID), input.findingId),
      "patch.apply": async (input: Parameters<typeof patches.apply>[1]) =>
        mutate(input.sessionID, (checkout) => patches.apply(checkout, input), true),
      "patch.recover": async (input: { sessionID: string; attemptID: string }) =>
        mutate(input.sessionID, (checkout) => patches.recover(checkout, input.attemptID)),
      // The instructions for an agent to write a finding's visual explainer (daemon-rendered).
      "explain.brief": async (input: { sessionID: string; findingId: string }) => {
        const checkout = await assertSession(input.sessionID)
        if (!services.explainer) throw new Error("Visual explainer service unavailable")
        return { brief: await services.explainer.brief(checkout.canonicalDirectory, input.findingId) }
      },
      "settings.get": async (input: { sessionID: string }) => {
        const checkout = await assertSession(input.sessionID)
        const state = await findings.get(checkout)
        let resolvedBase: string | undefined
        let baseError: string | undefined
        try {
          resolvedBase = state.settings.base || (await reviews.defaultBase(checkout.canonicalDirectory))
        } catch (cause) {
          baseError = cause instanceof Error ? cause.message : String(cause)
        }
        const agents = (await ctx.agent.list()).data
        const fallback = (key: "planAgent" | "taskAgent" | "fixNowAgent" | "reviewerId") =>
          resolveAgentRoles(agents, { ...state.settings, [key]: undefined })
        return {
          revision: state.revision,
          settings: state.settings,
          ...(resolvedBase ? { resolvedBase } : {}),
          ...(baseError ? { baseError } : {}),
          ...(state.maintenanceError ? { maintenanceError: state.maintenanceError } : {}),
          agents: agents
            .filter((agent) => !agent.hidden)
            .map((agent) => ({ id: agent.id, name: agent.name, mode: agent.mode, edits: agentEdits(agent) })),
          roles: resolveAgentRoles(agents, state.settings),
          fallbacks: {
            plan: fallback("planAgent").plan,
            task: fallback("taskAgent").task,
            fixNow: fallback("fixNowAgent").fixNow,
            reviewer: fallback("reviewerId").reviewer,
          },
        }
      },
      "settings.update": async (input: {
        sessionID: string
        expectedRevision: number
        reviewerId?: string
        planAgent?: string
        taskAgent?: string
        fixNowAgent?: string
        base: string
        display?: { mascot?: boolean; motion?: boolean }
        reportLanguage?: "english" | "french"
        findingRetentionDays?: number
        reviewDissolveDays?: number
        dispatchModelProviders?: string[]
        explainerOutputs?: ("html" | "excalidraw" | "markdown")[]
      }) =>
        mutate(input.sessionID, async (checkout) => {
          const agents = (await ctx.agent.list()).data
          for (const key of ["reviewerId", "planAgent", "taskAgent", "fixNowAgent"] as const) {
            const id = input[key]
            if (id && !agents.some((agent) => agent.id === id && !agent.hidden &&
              (!["reviewerId", "planAgent"].includes(key) || ["primary", "all"].includes(agent.mode))))
              throw new Error(`${key} must be an available ${key === "reviewerId" || key === "planAgent" ? "primary " : ""}agent`)
          }
          const { sessionID, expectedRevision, ...options } = input
          return findings.updateSettings(checkout, expectedRevision, options)
        }),
      "data.purge": async (input: { sessionID: string; confirmed: true }) =>
        mutate(input.sessionID, (checkout) => maintenance.purge(checkout, input.confirmed)),
      "maintenance.inspect": async (input: { sessionID: string }) =>
        maintenance.inspectReset(await assertSession(input.sessionID)),
      "maintenance.reset": async (input: { sessionID: string; token: string; confirmedLegacyReset: true }) =>
        mutate(input.sessionID, (checkout) => maintenance.reset(checkout, input)),
      "maintenance.stop-legacy": async (input: {
        sessionID: string
        legacySessionID: string
        assignmentID: string
        confirmed: true
      }) =>
        mutate(input.sessionID, (checkout) =>
          maintenance.stopLegacy(checkout, input.legacySessionID, input.assignmentID, input.confirmed),
        ),
    }
    return handlers
  }
  const handlers = handlersFor(services.assertSession)
  return Object.fromEntries(
    Object.entries(handlers).map(([name, handler]) => [
      name,
      (input: any, context?: BrowserPreparationContext) =>
        name === "describe"
          ? handler(input)
          : queue.run(CONTROL_RPCS.has(name) ? "control" : "normal", () => serve(name, handler, input, context)),
    ]),
  ) as typeof handlers

  async function serve(
    name: string,
    handler: unknown,
    input: any,
    context?: BrowserPreparationContext,
  ): Promise<unknown> {
    const checkout = await services.assertSession(input.sessionID)
    if (input.expectedCheckoutId && checkout.checkoutId !== input.expectedCheckoutId)
      throw new Error("Branch changed; refresh before continuing")
    if (input.expectedEpoch !== undefined && input.expectedEpoch !== ((await findings.get(checkout)).epoch ?? 0))
      throw new Error("Checkout was reset; refresh before continuing")
    const pinned = {
      ...checkout,
      ...(input.expectedEpoch !== undefined ? { expectedEpoch: input.expectedEpoch } : {}),
    }
    const scoped = handlersFor(async () => pinned)
    try {
      return await (
        scoped[name as keyof typeof scoped] as (input: any, context?: BrowserPreparationContext) => Promise<unknown>
      )(input, context)
    } catch (cause) {
      // Known viewer-preparation failures become declared RPC errors so
      // the UI shows the bounded reason instead of a generic transport
      // failure. Unexpected exceptions keep the server-side log.
      const reason = preparationFailureReason(cause)
      if (reason && context?.error) throw context.error("prepare_failed", reason, { reason })
      throw cause
    }
  }
}

interface BrowserPreparationContext {
  error?: (type: string, message: string, data?: unknown) => unknown
}

/** A bounded user-facing reason for known viewer-preparation failures, or undefined. */
export function preparationFailureReason(cause: unknown): string | undefined {
  if (!(cause instanceof PrepareError)) return undefined
  const message = cause.message.trim()
  return message ? message.slice(0, 300) : undefined
}
