import { describe, expect, test } from "bun:test"
import type { CheckoutSnapshot } from "../src/ui/state/workspace-controller"
import type { ReviewRequest, ReviewSnapshot } from "../src/contracts/review"
import { reviewPresentation, retainedEvidence } from "../src/ui/state/review-presentation"
import { MemoryStorage, seed } from "./helpers-v2"

const empty: CheckoutSnapshot = { revision: 0, findings: [], reviews: [], dispatches: [] }
const request = (status: ReviewRequest["status"], createdAt = 1): ReviewRequest => ({
  id: "r" + createdAt,
  sessionId: "s",
  scope: "uncommitted",
  createdAt,
  status,
  message: status,
})

describe("truthful review presentation", () => {
  test("separates no review, loading, retained refresh error and unavailable results", () => {
    expect(reviewPresentation().kind).toBe("loading")
    expect(reviewPresentation(empty).kind).toBe("new")
    expect(reviewPresentation(empty, false, "offline").kind).toBe("error")
    expect(reviewPresentation({ ...empty, reviewRequests: [request("completed")] }).kind).toBe("unavailable")
  })
  for (const status of ["failed", "uncertain", "cancelled"] as const)
    test(`${status} never animates as running`, () => {
      const view = reviewPresentation({ ...empty, reviewRequests: [request(status)] })
      expect(view.kind).toBe(status)
      expect(view.active).toBe(false)
    })
  test("active requests retain their own ID and never provide invented percentage", () => {
    const view = reviewPresentation({ ...empty, reviewRequests: [request("running", 2), request("failed", 3)] })
    expect(view.active).toBe(true)
    expect(view.requestId).toBe("r2")
    expect(view.label).toContain("uncommitted")
    expect(view.label).not.toContain("%")
  })
  test("evidence comes from the latest eligible publication, not aggregate instructions", async () => {
    const { store, context } = await seed(new MemoryStorage())
    const state = await store.get(context)
    const older = state.reviews[0]
    const newer: ReviewSnapshot = {
      ...older,
      id: "newer",
      createdAt: 200,
      findings: older.findings.map((f) => ({ ...f, context: "new publication context" })),
    }
    expect(retainedEvidence([older, newer], "CB-0001", 300)?.findings[0].context).toBe("new publication context")
    expect(retainedEvidence([older, { ...newer, expiresAt: 250 }], "CB-0001", 300)?.id).toBe(older.id)
    expect(retainedEvidence([older], "missing", 300)).toBeUndefined()
    expect(retainedEvidence([older], "CB-0001", older.expiresAt)).toBeUndefined()
    expect(reviewPresentation({ ...empty, reviews: [older] }, false, undefined, older.expiresAt).kind).toBe(
      "unavailable",
    )
  })
})
