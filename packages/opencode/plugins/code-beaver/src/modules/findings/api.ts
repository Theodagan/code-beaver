// The findings module's published surface. Other modules import only this file.
export {
  deadline,
  DEFAULT_FINDING_RETENTION_DAYS,
  DEFAULT_REVIEW_DISSOLVE_DAYS,
  reviewName,
  reviewAvailable,
  retentionMs,
} from "../../contracts/review-policy.ts"
export {
  CHECKOUT_STORE_PREFIX,
  MAX_RETENTION_MS,
  retained,
  capturedReviews,
  reviewState,
  type CheckoutContext,
  type CheckoutState,
} from "./domain/checkout-state.ts"
export { findingIdentity, recordOccurrence, transitionFinding, validateFinding } from "./domain/review-state.ts"
export { ACTIVE_JOBS, assertNoWriter, checkoutOperation } from "./application/checkout-lock.ts"
export { createFindingsService, type ActionContext, type FindingsPorts } from "./application/findings-service.ts"
export { createDeferService, type DeferPorts } from "./application/defer-service.ts"
export type { ReviewStore } from "./ports/review-store.ts"
export type { CheckoutResolver } from "./ports/checkout-resolver.ts"
export type { DeferredIssueFields, DeferredIssueResult, DeferredIssueWriter } from "./ports/deferred-issue-writer.ts"
export { createFindingCheckService } from "./application/finding-check-service.ts"
export { createCodeHistoryService } from "./application/code-history-service.ts"
export type { CheckSession } from "./ports/check-session.ts"
