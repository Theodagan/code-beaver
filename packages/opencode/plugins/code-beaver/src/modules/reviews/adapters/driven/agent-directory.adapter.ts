import type { AgentDirectory, AgentEntry } from "../../ports/agent-directory.ts"

/** The slice of the host's `agent` domain this adapter calls. */
export interface HostAgentApi {
  list(): Promise<{ data: readonly AgentEntry[] }>
}

export function createAgentDirectory(host: { readonly agent: HostAgentApi }): AgentDirectory {
  return {
    async list() {
      return [...(await host.agent.list()).data]
    },
  }
}
