import { describe, expect, test } from "bun:test"
import type { DispatchRecord, ReviewFinding, ReviewScope } from "../src/contracts/review"

describe("Code Beaver typed contracts", () => {
  test("models an explicitly scoped checkout review", () => {
    const scope: ReviewScope = { mode: "working-tree", base: "main", paths: ["src/app.ts"] }
    expect(scope.mode).toBe("working-tree")
    expect(scope.base).toBe("main")
  })

  test("keeps a user directive and exact patch distinct", () => {
    const finding: Pick<ReviewFinding, "directive" | "patch"> = {
      directive: { kind: "custom", text: "Preserve the public API", updatedAt: 1 },
      patch: { diff: "--- a/file.ts\n+++ b/file.ts\n", sourceReviewId: "review-1", createdAt: 1 },
    }
    expect(finding.directive?.text).toBe("Preserve the public API")
    expect(finding.patch?.sourceReviewId).toBe("review-1")
  })

  test("records a versioned, user-initiated dispatch hand-off with no child session", () => {
    const record: DispatchRecord = {
      id: "dispatch-1",
      actionId: "action-1",
      sourceSessionId: "session-1",
      target: "task",
      ids: ["CB-0001"],
      versions: { "CB-0001": 2 },
      at: 1,
      status: "sent",
    }
    expect(record.versions["CB-0001"]).toBe(2)
    expect(record).not.toHaveProperty("childSessionId")
  })

  test("a finding carries its fix choice", () => {
    const finding: Pick<ReviewFinding, "fixChoice"> = { fixChoice: "steering" }
    expect(finding.fixChoice).toBe("steering")
  })
})
