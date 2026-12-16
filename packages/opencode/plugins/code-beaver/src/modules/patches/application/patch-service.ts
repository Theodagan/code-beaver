import type { PatchAttempt } from "../../../contracts/review"
import {
  assertNoWriter,
  checkoutOperation,
  capturedReviews,
  transitionFinding,
  type CheckoutContext,
  type ReviewStore,
} from "../../findings/api.ts"
import type { PatchApplier } from "../ports/patch-applier.ts"

export interface PatchPorts {
  store: ReviewStore
  patches: PatchApplier
}

export function createPatchService({ store, patches }: PatchPorts, now = Date.now) {
  async function preview(checkout: CheckoutContext, findingId: string) {
    const state = await store.get(checkout)
    assertNoWriter(state)
    const finding = state.findings.find((item) => item.id === findingId)
    if (!finding?.patch || finding.state !== "open")
      throw new Error("No current executable patch for this open finding")
    const review = capturedReviews(state.reviews).find((review) => review.id === finding.patch!.sourceReviewId)
    if (!review) throw new Error("Patch source review has expired")
    const patch = await patches.preview(checkout.canonicalDirectory, finding.patch.diff)
    if (review.scope.mode !== "snapshot" && patch.files.some((file) => !review.changedFiles.includes(file.file)))
      throw new Error("Patch includes files outside its source review")
    await patches.apply(checkout.canonicalDirectory, finding.patch.diff, true)
    return { findingId, findingVersion: finding.version, ...patch, diff: finding.patch.diff }
  }

  async function apply(
    checkout: CheckoutContext,
    input: {
      sessionID: string
      actionID: string
      findingId: string
      expectedVersion: number
      diffHash: string
      files: { file: string; before: string; after: string }[]
      confirmed: true
    },
  ) {
    if (input.confirmed !== true) throw new Error("Explicit whole-patch confirmation is required")
    return checkoutOperation(`files:${checkout.canonicalDirectory}`, async () => {
      const initial = await store.get(checkout)
      const previous = initial.patchAttempts.find((item) => item.id === input.actionID)
      if (previous) {
        if (
          previous.sourceSessionId !== input.sessionID ||
          previous.findingId !== input.findingId ||
          previous.diffHash !== input.diffHash
        )
          throw new Error("Patch action ID belongs to another request")
        return previous
      }
      const proposal = await preview(checkout, input.findingId)
      if (
        proposal.findingVersion !== input.expectedVersion ||
        proposal.diffHash !== input.diffHash ||
        JSON.stringify(proposal.files) !== JSON.stringify(input.files)
      )
        throw new Error("Patch or original content changed after preview")
      const attempt: PatchAttempt = {
        id: input.actionID,
        findingId: input.findingId,
        findingVersion: input.expectedVersion,
        sourceSessionId: input.sessionID,
        diffHash: proposal.diffHash,
        files: proposal.files,
        status: "applying",
        createdAt: now(),
      }
      await store.mutate(checkout, undefined, (state) => {
        assertNoWriter(state)
        if (
          !state.findings.some(
            (finding) =>
              finding.id === input.findingId && finding.version === input.expectedVersion && finding.state === "open",
          )
        )
          throw new Error("Finding changed before patch admission")
        state.patchAttempts.push(attempt)
      })
      try {
        const rechecked = await patches.preview(checkout.canonicalDirectory, proposal.diff)
        if (JSON.stringify(rechecked.files) !== JSON.stringify(proposal.files))
          throw new Error("Source changed immediately before application")
        // Revalidate branch identity after asynchronous preflight, immediately before a physical write.
        await store.mutate(checkout, undefined, () => undefined)
        await patches.apply(checkout.canonicalDirectory, proposal.diff, false)
        return await recover(checkout, attempt.id)
      } catch (cause) {
        // A lost acknowledgement is not proof that no file changed. Inspect hashes;
        // never roll back content that an external editor might have changed.
        const recovered = await recover(checkout, attempt.id)
        if (recovered.status === "failed") throw cause
        return recovered
      }
    })
  }

  async function recover(checkout: CheckoutContext, attemptId: string) {
    const state = await store.get(checkout)
    const attempt = state.patchAttempts.find((item) => item.id === attemptId)
    if (!attempt) throw new Error("Patch attempt unavailable")
    if (["applied", "failed"].includes(attempt.status)) return attempt
    const hashes = await Promise.all(
      attempt.files.map(async (file) => {
        try {
          return await patches.hash(checkout.canonicalDirectory, file.file)
        } catch {
          return undefined
        }
      }),
    )
    const applied = hashes.every((hash, index) => hash === attempt.files[index].after)
    const untouched = hashes.every((hash, index) => hash === attempt.files[index].before)
    const result = await store.mutate(checkout, undefined, (current) => {
      const saved = current.patchAttempts.find((item) => item.id === attemptId)!
      saved.status = applied ? "applied" : untouched ? "failed" : "uncertain"
      if (applied) {
        const finding = current.findings.find((finding) => finding.id === saved.findingId)
        if (finding?.version === saved.findingVersion && finding.state === "open")
          transitionFinding(finding, {
            state: "fixed",
            actor: "user",
            reason: "User-accepted exact patch; no test verification claimed",
            at: now(),
          })
      }
      return saved
    })
    return result.result
  }

  return { preview, apply, recover }
}
