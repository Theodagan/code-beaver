import type { CodeHistory, CodeHistoryResult } from "../ports/code-history.ts"
import type { ReviewStore } from "../ports/review-store.ts"
import { capturedReviews, type CheckoutContext } from "../domain/checkout-state.ts"

export function createCodeHistoryService(ports: { store: ReviewStore; history: CodeHistory }, now = Date.now) {
  const cache = new Map<string, { at: number; result: Promise<CodeHistoryResult> }>()
  return {
    async get(checkout: CheckoutContext, findingId: string, signal?: AbortSignal) {
      const state = await ports.store.get(checkout)
      const finding = state.findings.find((f) => f.id === findingId)
      if (!finding) throw new Error("Finding expired or unavailable")
      const review = capturedReviews(state.reviews)
        .sort((a, b) => b.createdAt - a.createdAt)
        .find((r) => r.summary.findingIds.includes(findingId))
      const key = JSON.stringify([
        checkout.checkoutId,
        state.epoch,
        review?.sourceFingerprint,
        finding.file,
        finding.line,
        finding.context,
        await ports.history
          .version?.(checkout.canonicalDirectory, finding.file, signal)
          .catch(() => `unavailable:${now()}`),
      ])
      let result = cache.get(key)
      if (result && now() - result.at >= 15_000) {
        cache.delete(key)
        result = undefined
      }
      if (!result) {
        if (cache.size >= 100) cache.delete(cache.keys().next().value!)
        result = {
          at: now(),
          result: ports.history.read(checkout.canonicalDirectory, finding.file, finding.line, review?.headRef, signal),
        }
        cache.set(key, result)
        result.result.catch(() => cache.delete(key))
      }
      return result.result
    },
  }
}
