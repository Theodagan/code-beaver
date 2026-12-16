import { listOrcaTasks } from "../../../../../orca-workers.mjs"
import type { OrcaTasks } from "../../ports/orca-tasks.ts"

/** Wraps the read-only Orca worker API behind the port. */
export function createOrcaTasks(options: { cwd?: string } = {}): OrcaTasks {
  return {
    async list(input) {
      input.signal?.throwIfAborted()
      return listOrcaTasks({ ...(input.run ? { run: input.run } : {}), ...(options.cwd ? { cwd: options.cwd } : {}) })
    },
  }
}
