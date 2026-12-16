import { describe, expect, test } from "bun:test"
import type { ReviewFinding } from "../src/contracts/review"
import {
  findingIdentity,
  recordOccurrence,
  severityGroups,
  transitionFinding,
  validateFinding,
} from "../src/modules/findings/domain/review-state"

function finding(overrides: Partial<ReviewFinding> = {}): ReviewFinding {
  return {
    id: "CB-0001",
    file: "src/index.ts",
    line: 12,
    severity: "High",
    title: "Validate input",
    type: "bug",
    context: "if (value) {",
    problem: "Empty input bypasses this check.",
    violation: "Input must be validated.",
    proposedFix: "Check for null explicitly.",
    state: "open",
    version: 1,
    createdAt: 100,
    history: [{ state: "open", actor: "review", at: 100 }],
    occurrences: [{ reviewId: "review-1", sessionId: "session-1", at: 100 }],
    ...overrides,
  }
}

describe("checkout review domain", () => {
  test("accepts report-compatible locations without narrowing string evidence", () => {
    for (const line of [1, "237–268", "12-19", "  function validate(input)  "]) {
      const item = finding({ line })
      expect(validateFinding(item)).toEqual([])
      expect(item.line).toBe(line)
    }
    for (const line of [0, -1, NaN, Infinity, "", "  \n"]) {
      expect(validateFinding(finding({ line })).length).toBeGreaterThan(0)
    }
  })

  test("identity uses normalized evidence rather than title alone", () => {
    expect(findingIdentity(finding())).toBe(findingIdentity(finding({ context: " if (value) {  " })))
    expect(findingIdentity(finding())).not.toBe(findingIdentity(finding({ problem: "A different bug." })))
  })

  test("keeps findings ordered by severity", () => {
    const groups = severityGroups([
      finding({ id: "CB-0002", severity: "Low" }),
      finding({ id: "CB-0003", severity: "Medium" }),
      finding(),
    ])
    expect(groups.map((group) => group.severity)).toEqual(["High", "Medium", "Low"])
  })

  test("closes a user-accepted patch distinctly from a verified agent fix", () => {
    const item = finding()
    expect(transitionFinding(item, { state: "fixed", actor: "user", reason: "Unified patch applied", at: 200 })).toBe(
      true,
    )
    expect(item.history.at(-1)?.reason).toBe("Unified patch applied")
    expect(() => transitionFinding(finding(), { state: "fixed", actor: "Build", at: 200 })).toThrow("verification")
  })

  test("reopens fixed findings only for later review occurrences", () => {
    const item = finding()
    transitionFinding(item, { state: "fixed", actor: "user", at: 200 })
    expect(recordOccurrence(item, { reviewId: "review-old", sessionId: "session-2", at: 150 })).toBe("added")
    expect(item.state).toBe("fixed")
    expect(recordOccurrence(item, { reviewId: "review-new", sessionId: "session-2", at: 300 })).toBe("reopened")
    expect(item.state).toBe("open")
    expect(recordOccurrence(item, { reviewId: "review-new", sessionId: "session-2", at: 300 })).toBe("duplicate")
  })
})
