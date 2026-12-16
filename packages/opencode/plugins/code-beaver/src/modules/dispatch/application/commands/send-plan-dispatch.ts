import { createHash } from "node:crypto"
import type { DispatchModel, DispatchRecord } from "../../../../contracts/review"
import {
  assertNoWriter,
  capturedReviews,
  checkoutOperation,
  type CheckoutContext,
  type ReviewStore,
} from "../../../findings/api.ts"
import type { AgentDirectory } from "../../../reviews/api.ts"
import { buildDispatchPacket, planDispatchPrompt, type DispatchPacket } from "../../domain/dispatch-packet.ts"
import { resolveDispatchModel, selectFindings, type DispatchSendInput } from "./send-dispatch.ts"

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex")

/**
 * The user's own chat, as Plan dispatch needs it. No child session: Plan is interactive by
 * definition, so the hand-off happens where the user is already talking.
 */
export interface PlanChannel {
  switchAgent(input: { sessionID: string; agent: string }): Promise<unknown>
  switchModel(input: { sessionID: string; model: DispatchModel }): Promise<unknown>
  /** Starts (or steers into) the turn with a short, human-only line. Never the packet itself. */
  prompt(input: { sessionID: string; id: string; delivery: "steer"; text: string }): Promise<unknown>
  /**
   * Queues `text` to be spliced into this session's very next model request only. It is never
   * persisted to the transcript and never rendered in chat — the host's own `context` hook
   * delivers it straight to the model and nothing else ever sees it (verified live: see
   * docs/plans/fire-on-click-dispatch-f1c7e2/spike-results.md, S-plan).
   */
  deliverHidden(sessionID: string, text: string): void
}

export interface PlanDispatchPorts {
  store: ReviewStore
  agents: AgentDirectory
  channel: PlanChannel
  sessionModel?: (sessionID: string) => Promise<DispatchModel | undefined>
  changed?: (sessionID: string) => void | Promise<unknown>
}

/**
 * Hands a batch of findings to Plan in the user's own chat: switch the chat to `plan`, pin the
 * resolved model, deliver the full packet invisibly, then post one short line to start the turn.
 * Idempotent by actionID; never creates a child session. The visible chat never carries finding
 * content or steering text — only the short line below.
 */
export async function startPlanDispatch(
  ports: PlanDispatchPorts,
  checkout: CheckoutContext,
  input: DispatchSendInput,
  now: () => number,
): Promise<DispatchRecord> {
  if (input.confirmed !== true) throw new Error("Explicit dispatch confirmation is required")
  const { store, agents, channel } = ports
  return checkoutOperation(checkout.checkoutId, async () => {
    const id = `dispatch-${hash([input.sessionID, input.actionID]).slice(0, 32)}`
    const cached = (await store.get(checkout)).dispatches.find((item) => item.id === id)
    if (cached) return cached
    if (!(await agents.list()).some((agent) => agent.id === input.agent && !agent.hidden && ["primary", "all"].includes(agent.mode ?? "")))
      throw new Error("The plan agent is unavailable")
    const { model } = await resolveDispatchModel(
      { agents, sessionModel: ports.sessionModel },
      { sessionID: input.sessionID, agent: input.agent, model: input.model },
    )
    const { result } = await store.mutate(checkout, undefined, (state) => {
      const epoch = state.epoch ?? 0
      if (input.expectedEpoch !== undefined && input.expectedEpoch !== epoch)
        throw new Error("Checkout was reset; refresh and confirm the selection again")
      assertNoWriter(state)
      const selected = selectFindings(state.findings, input)
      const reviews = capturedReviews(state.reviews)
      const packet = buildDispatchPacket({
        target: "interactive",
        checkoutId: checkout.checkoutId,
        selected,
        findings: state.findings,
        reviews,
      })
      const record: DispatchRecord = {
        id,
        actionId: input.actionID,
        sourceSessionId: input.sessionID,
        target: "interactive",
        agent: input.agent,
        ...(model ? { model } : {}),
        epoch,
        ids: [...input.ids],
        versions: { ...input.expectedVersions },
        at: now(),
        status: "sent",
      }
      state.dispatches.push(record)
      return { record, packet }
    })
    // The record is durable before any side effect: a replay must never switch the chat's agent
    // or start a second turn.
    await deliver(channel, input.sessionID, id, input.agent, model, result.packet).catch(async (cause) => {
      await store.mutate(checkout, undefined, (state) => {
        const saved = state.dispatches.find((item) => item.id === id)
        if (saved) {
          saved.status = "uncertain"
          saved.error = cause instanceof Error ? cause.message : String(cause)
        }
      })
    })
    void Promise.resolve(ports.changed?.(input.sessionID)).catch(() => undefined)
    return (await store.get(checkout)).dispatches.find((item) => item.id === id)!
  })
}

async function deliver(
  channel: PlanChannel,
  sessionID: string,
  id: string,
  agent: string,
  model: DispatchModel | undefined,
  packet: DispatchPacket,
) {
  await channel.switchAgent({ sessionID, agent })
  if (model) await channel.switchModel({ sessionID, model })
  channel.deliverHidden(sessionID, planDispatchPrompt(packet))
  const count = packet.findings.length
  await channel.prompt({
    sessionID,
    id: `msg_plan_dispatch_${id.slice(-24)}`,
    delivery: "steer",
    text: `Dispatching ${count} finding${count === 1 ? "" : "s"} to ${agent}.`,
  })
}
