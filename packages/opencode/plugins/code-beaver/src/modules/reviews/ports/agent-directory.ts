export interface AgentPermissionRule {
  action: string
  resource: string
  effect: string
}

export interface AgentEntry {
  id: string
  name?: string
  hidden?: boolean
  mode?: string
  /** The model the agent is configured with; absent when it follows the session or host default. */
  model?: { id: string; providerID: string; variant?: string }
  permissions?: readonly AgentPermissionRule[]
}

/** The agents the host currently offers. */
export interface AgentDirectory {
  list(): Promise<AgentEntry[]>
}
