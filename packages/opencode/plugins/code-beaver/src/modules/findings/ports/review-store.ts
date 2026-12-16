import type { ReviewPublication, ReviewRequest } from "../../../contracts/review"
import type { CheckoutContext, CheckoutState } from "../domain/checkout-state.ts"

/**
 * Checkout-scoped review state. Every write is serialized per checkout, compares
 * `expectedRevision` when given, and bumps the revision only when the state changed.
 */
export interface ReviewStore {
  get(checkout: CheckoutContext): Promise<CheckoutState>
  /** Expiry only, including inactive branches; never authorizes user writes there. */
  expire(
    checkout: CheckoutContext,
    remove: (artifact: CheckoutState["artifacts"][number]) => Promise<void>,
  ): Promise<CheckoutState>
  mutate<T>(
    checkout: CheckoutContext,
    expectedRevision: number | undefined,
    update: (state: CheckoutState) => T | Promise<T>,
  ): Promise<{ state: CheckoutState; result: T }>
  /** Replaces the state with an empty one and advances the reset epoch. */
  purge(checkout: CheckoutContext, confirmed: boolean): Promise<void>
  appendReview(
    checkout: CheckoutContext,
    publication: ReviewPublication,
  ): Promise<{ state: CheckoutState; ids: string[] }>
  reserveReviewRequest(
    checkout: CheckoutContext,
    request: ReviewRequest,
  ): Promise<{ state: CheckoutState; request: ReviewRequest; created: boolean }>
  updateReviewRequest(
    checkout: CheckoutContext,
    requestId: string,
    update: (request: ReviewRequest) => void,
  ): Promise<CheckoutState>
}
