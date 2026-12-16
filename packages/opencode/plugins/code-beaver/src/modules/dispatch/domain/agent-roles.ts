import type { CheckoutSettings } from "../../../contracts/review"

/** Pure rules for resolving each dispatch role from the checkout's settings. */
export interface RoleAgent {
  id: string
  name?: string
  mode?: string
  hidden?: boolean
  permissions?: readonly { action: string; resource: string; effect: string }[]
}

/** Last matching wildcard edit rule defines the agent's general editing capability. */
export function agentEdits(agent: RoleAgent): boolean {
  let allowed = true
  for (const rule of agent.permissions ?? [])
    if ((rule.action === "*" || rule.action === "edit") && rule.resource === "*") allowed = rule.effect !== "deny"
  return allowed
}

const visible = (agents: readonly RoleAgent[]) => agents.filter((agent) => !agent.hidden)
const primary = (agents: readonly RoleAgent[]) =>
  visible(agents).filter((agent) => agent.mode === "primary" || agent.mode === "all")
const pick = (id: string | undefined, candidates: readonly RoleAgent[]) => candidates.find((agent) => agent.id === id)

/**
 * Role resolution, settings first, dynamic fallbacks second (stale settings fall back the
 * same way an unset role does). No role resolves to a hidden agent;
 * task falls back to the host's built-in `build` default.
 */
export function resolveAgentRoles(agents: readonly RoleAgent[], settings: Partial<CheckoutSettings> = {}) {
  const primaries = primary(agents)
  const anyVisible = visible(agents)
  const plan = pick(settings.planAgent, primaries) ?? pick("plan", primaries) ?? primaries.find((agent) => !agentEdits(agent))
  const task =
    pick(settings.taskAgent, anyVisible) ?? pick("build", anyVisible) ?? primaries.find((agent) => agentEdits(agent))
  const fixNow = pick(settings.fixNowAgent, anyVisible) ?? task
  const reviewer =
    pick(settings.reviewerId, primaries) ??
    primaries.find((agent) => !agentEdits(agent) && agent.id !== plan?.id) ??
    plan
  return { plan: plan?.id, task: task?.id, fixNow: fixNow?.id, reviewer: reviewer?.id }
}
