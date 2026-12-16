import { createGate, createRunner, type HostSession } from "../../../../../../shared/dispatch/index.mjs"
import type { TaskRunner } from "../../ports/task-runner.ts"

/** Child sessions through the host session domain, sharing one concurrency gate per server. */
export function createTaskRunner(host: { readonly session: any }, options: { limit?: number } = {}): TaskRunner {
  const session = host.session as HostSession
  const runner = createRunner({ session, gate: createGate({ limit: options.limit ?? 2 }) })
  return {
    start(spec) {
      return runner.start({
        parentSessionID: spec.parentSessionID,
        agent: spec.agent,
        ...(spec.model
          ? {
              model: {
                providerID: spec.model.providerID,
                id: spec.model.modelID,
                ...(spec.model.variant ? { variant: spec.model.variant } : {}),
              },
            }
          : {}),
        title: spec.title,
        prompt: spec.prompt,
        resources: spec.resources,
        ...(spec.location ? { location: spec.location } : {}),
        ...(spec.authorize ? { authorize: spec.authorize } : {}),
      })
    },
    async interrupt(childSessionID) {
      await session.interrupt({ sessionID: childSessionID, resume: false })
    },
  }
}
