import { executeDeferredIssueWrite } from "../../../../../../../lib/deferred-issue-write-io.mjs"
import type { DeferredIssueWriter } from "../../ports/deferred-issue-writer.ts"

/** The shared `lib/` writer answers with JSON text; the port speaks parsed data. */
export function createDeferredIssueWriter(): DeferredIssueWriter {
  return {
    async write(fields, directory) {
      return JSON.parse(await executeDeferredIssueWrite(fields, directory))
    },
  }
}
