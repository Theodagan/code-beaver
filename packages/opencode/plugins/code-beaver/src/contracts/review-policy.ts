import type { ReviewScope } from "./review"

export const DAY_MS = 86_400_000
export const DEFAULT_FINDING_RETENTION_DAYS = 30
export const DEFAULT_REVIEW_DISSOLVE_DAYS = 15

export function deadline(at: number, days: number): number {
  const result = at + days * DAY_MS
  if (!Number.isSafeInteger(days) || days < 1 || !Number.isSafeInteger(result) || Math.abs(result) > 8.64e15)
    throw new Error("Duration must be a positive whole number of days within the supported date range")
  return result
}

export function reviewAvailable(
  review: { createdAt: number; expiresAt: number; dissolveAt?: number; dissolvedAt?: number },
  now = Date.now(),
): boolean {
  return (
    review.dissolvedAt === undefined &&
    review.expiresAt > now &&
    (review.dissolveAt ?? deadline(review.createdAt, DEFAULT_REVIEW_DISSOLVE_DAYS)) > now
  )
}

export function reviewName(review: { name?: string; focus?: string; scope: ReviewScope }): string {
  return review.name?.trim() || review.focus?.trim().split(/\r?\n/)[0]?.slice(0, 80) || `Review · ${review.scope.mode}`
}

/** The finding retention window of one checkout: its setting, or the default. */
export function retentionMs(settings: { findingRetentionDays?: number } | undefined): number {
  return (settings?.findingRetentionDays ?? DEFAULT_FINDING_RETENTION_DAYS) * DAY_MS
}
