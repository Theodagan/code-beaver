import type { ReviewFinding, ReviewSnapshot } from "../../contracts/review"
import { reviewAvailable, reviewName } from "../../contracts/review-policy"
export { reviewAvailable, reviewName }

export type ReviewView = "all" | "misc" | { reviewId: string }

export function availableReviews(reviews: readonly ReviewSnapshot[], now = Date.now()) {
  return reviews.filter((review) => reviewAvailable(review, now)).sort((a, b) => b.createdAt - a.createdAt)
}

export function viewFindings(
  findings: readonly ReviewFinding[],
  reviews: readonly ReviewSnapshot[],
  view: ReviewView,
  now = Date.now(),
) {
  if (view === "all") return [...findings]
  const active = availableReviews(reviews, now)
  const ids = new Set(
    (view === "misc" ? active : active.filter((review) => review.id === view.reviewId)).flatMap(
      (review) => review.summary.findingIds,
    ),
  )
  return findings.filter((finding) => (view === "misc" ? !ids.has(finding.id) : ids.has(finding.id)))
}
