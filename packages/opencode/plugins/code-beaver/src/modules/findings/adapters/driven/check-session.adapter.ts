import type { CheckSession } from "../../ports/check-session.ts"

/** The SDK wraps session-create fields inside `id`; normalize both at one boundary. */
interface HostCreateInput {
  id?: { parentID?: string; agent?: string; title?: string; location?: { directory?: string } } | string
  parentID?: string
  agent?: string
  title?: string
  location?: { directory?: string }
}

/** `host.session` is read at call time, so host replacement and errors pass through. */
export function createCheckSession(host: { readonly session: any }): CheckSession {
  return {
    async launch({ parentSessionID, agent, location }) {
      if (typeof host?.session?.create !== "function")
        return { reason: "This host cannot create the reviewer child session; Check cannot run isolated" }
      try {
        const created = (await host.session.create({
          id: { parentID: parentSessionID, agent, title: `Code Beaver Check · ${parentSessionID}`, location },
        })) as { id?: string } | undefined
        const childSessionID = created?.id
        if (typeof childSessionID !== "string" || !childSessionID)
          return { reason: "The reviewer child session was not created; retry by requesting a new Check" }
        return { childSessionID }
      } catch (cause) {
        return { reason: `Reviewer child launch failed: ${cause instanceof Error ? cause.message : String(cause)}` }
      }
    },
    prompt: (input) => host.session.prompt(input),
  }
}
