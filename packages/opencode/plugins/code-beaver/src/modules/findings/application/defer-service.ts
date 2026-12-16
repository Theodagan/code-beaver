import { createHash } from "node:crypto"
import type { CheckoutContext } from "../domain/checkout-state.ts"
import { transitionFinding } from "../domain/review-state.ts"
import type { DeferredIssueWriter } from "../ports/deferred-issue-writer.ts"
import type { ReviewStore } from "../ports/review-store.ts"
import { assertNoWriter, checkoutOperation } from "./checkout-lock.ts"

export interface DeferPorts {
  store: ReviewStore
  issues: DeferredIssueWriter
}

export function createDeferService({ store, issues }: DeferPorts, now = Date.now) {
  async function defer(
    checkout: CheckoutContext,
    input: {
      sessionID: string
      findingId: string
      expectedVersion: number
      actionID: string
      reason?: string
      confirmed: true
    },
  ) {
    if (input.confirmed !== true) throw new Error("Deferred-document creation requires confirmation")
    return checkoutOperation(`files:${checkout.canonicalDirectory}`, async () => {
      const state = await store.get(checkout)
      assertNoWriter(state)
      const finding = state.findings.find((item) => item.id === input.findingId)
      if (!finding) throw new Error("Finding expired or unavailable")
      if (finding.state === "deferred" && finding.deferred) return { path: finding.deferred.path }
      const key = createHash("sha256").update(`${input.sessionID}:${input.actionID}`).digest("hex")
      const cached = state.deferredRequests.find((request) => request.id === key)
      if (cached) {
        if (cached.status === "completed") return { path: cached.path }
        throw new Error(
          "Deferred write admission is uncertain. Inspect docs/issues before retrying; no automatic duplicate write.",
        )
      }
      if (finding.state !== "open" || finding.version !== input.expectedVersion)
        throw new Error("Finding changed; refresh before documenting")
      await store.mutate(checkout, undefined, (current) => {
        assertNoWriter(current)
        current.deferredRequests.push({ id: key, findingId: finding.id, status: "uncertain", createdAt: now() })
      })
      const output = await issues.write(
        {
          mode: "create",
          title: `${finding.id} ${finding.title}`,
          source: `Code Beaver ${finding.id}; source session ${input.sessionID}`,
          severity: finding.severity,
          type: finding.type,
          file: finding.file,
          line: String(finding.line),
          problem: finding.problem,
          context: finding.context,
          violation: finding.violation,
          fixSuggestion: `${finding.proposedFix}${finding.directive ? `\n\nVerbatim user directive:\n${finding.directive.text}` : ""}${input.reason ? `\n\nDeferral reason:\n${input.reason}` : ""}`,
        },
        checkout.canonicalDirectory,
      )
      if (output.status !== "written" || typeof output.path !== "string")
        throw new Error(`Deferred issue creation failed: ${JSON.stringify(output.errors ?? output.status)}`)
      const documentPath = output.path
      const reconciled = await store.mutate(checkout, undefined, (current) => {
        const request = current.deferredRequests.find((request) => request.id === key)!
        request.status = "completed"
        request.path = documentPath
        const currentFinding = current.findings.find((item) => item.id === finding.id)
        if (!currentFinding || currentFinding.version !== input.expectedVersion || currentFinding.state !== "open") {
          return false
        }
        currentFinding.deferred = { path: documentPath, createdAt: now() }
        transitionFinding(currentFinding, {
          state: "deferred",
          actor: "user",
          reason: input.reason ?? `Documented at ${documentPath}`,
          at: now(),
        })
        return true
      })
      if (!reconciled.result)
        throw new Error(
          `Document created at ${documentPath}, but finding changed; reconcile manually rather than overwriting it`,
        )
      return { path: documentPath }
    })
  }
  return { defer }
}
