import { randomUUID } from "node:crypto"
import type { CheckoutContext } from "../../findings/api.ts"
import { dispatchStatus } from "./queries/dispatch-status.ts"
import {
  cancelDispatch,
  recoverDispatches,
  resolveDispatchModel,
  startDispatch,
  type DispatchPorts,
  type DispatchSendInput,
} from "./commands/send-dispatch.ts"
import { startPlanDispatch, type PlanChannel } from "./commands/send-plan-dispatch.ts"
import { dispatchModels } from "./queries/model-catalog.ts"
import type { ModelCatalog } from "../ports/model-catalog.ts"
import { startToolDispatch, type ToolDispatchInput } from "./commands/tool-dispatch.ts"
import { watchOrca, type OrcaWatchInput, type OrcaWatchPorts } from "./queries/orca-watch.ts"
import type { OrcaTasks } from "../ports/orca-tasks.ts"
import { resolveAgentRoles } from "../domain/agent-roles.ts"

export interface DispatchServicePorts extends DispatchPorts {
  sessions: { get(input: { sessionID: string }): Promise<{ outcome?: string } | undefined> }
  /** Plan dispatch only; absent hosts (most tests) never see `sendPlan` called. */
  channel?: PlanChannel
  /** The dispatch sheet's model picker; absent hosts refuse `models()`. */
  catalog?: ModelCatalog
  /** Read-only Orca task listing for the `dispatch` tool's watch view; absent hosts refuse `watch()`. */
  orca?: OrcaTasks
  /** Optional one-line recap of Orca status changes for the watch title. */
  recap?: OrcaWatchPorts["recap"]
  sleep?: OrcaWatchPorts["sleep"]
}

export function createDispatchService(input: DispatchServicePorts, now = Date.now) {
  const ports: DispatchServicePorts = { ...input, owner: input.owner ?? `${process.pid}:${randomUUID()}` }
  return {
    /** Starts one child session per finding on the spot. One finding is Fix Now. */
    send(checkout: CheckoutContext, input: DispatchSendInput) {
      return startDispatch(ports, checkout, input, now)
    },
    /** Plan only: hands the batch to Plan in the user's own chat. Never a child session. */
    async sendPlan(checkout: CheckoutContext, input: Omit<DispatchSendInput, "agent">) {
      if (!ports.channel) throw new Error("Plan dispatch is unavailable: no interactive channel wired")
      const agent = resolveAgentRoles(await ports.agents.list(), (await ports.store.get(checkout)).settings).plan
      if (!agent) throw new Error("No interactive plan agent is available")
      return startPlanDispatch(
        {
          store: ports.store,
          agents: ports.agents,
          channel: ports.channel,
          sessionModel: ports.sessionModel,
          changed: ports.changed,
        },
        checkout,
        { ...input, agent },
        now,
      )
    },
    /** The model a dispatch to `agent` would run on, for the sheet to show before sending. */
    model(input: { sessionID: string; agent: string; model?: DispatchSendInput["model"] }) {
      return resolveDispatchModel(ports, input)
    },
    /** Every model the dispatch sheet's picker can offer, settings-restricted. */
    models(checkout: CheckoutContext) {
      if (!ports.catalog) throw new Error("The model catalog is unavailable")
      return dispatchModels({ store: ports.store, catalog: ports.catalog }, checkout)
    },
    cancel(
      checkout: CheckoutContext,
      input: { sessionID: string; dispatchId: string; findingId?: string; confirmed: true },
    ) {
      return cancelDispatch(ports, checkout, input, now)
    },
    status(checkout: CheckoutContext) {
      return dispatchStatus(ports, checkout)
    },
    /**
     * The model-callable `dispatch` tool: one worker child session, no record. The checkout's
     * settings, when the session belongs to one, restrict the allowed model providers.
     */
    async tool(checkout: CheckoutContext | undefined, input: Omit<ToolDispatchInput, "allowedProviders">) {
      const allowedProviders = checkout
        ? ((await ports.store.get(checkout)).settings.dispatchModelProviders ?? [])
        : []
      return startToolDispatch(
        {
          agents: ports.agents,
          runner: ports.runner,
          ...(ports.sessionModel ? { sessionModel: ports.sessionModel } : {}),
          ...(ports.catalog ? { catalog: ports.catalog } : {}),
        },
        { ...input, allowedProviders },
      )
    },
    /** The `dispatch` tool's orca backend: an inline, read-only view of an Orca Run's tasks. */
    watch(input: OrcaWatchInput) {
      if (!ports.orca) throw new Error("The Orca watch is unavailable on this host")
      return watchOrca(
        { orca: ports.orca, ...(ports.recap ? { recap: ports.recap } : {}), ...(ports.sleep ? { sleep: ports.sleep } : {}) },
        input,
      )
    },
    /** Settles tasks a previous process left unfinished. */
    recover(checkout: CheckoutContext) {
      return recoverDispatches(ports, checkout, now)
    },
  }
}
