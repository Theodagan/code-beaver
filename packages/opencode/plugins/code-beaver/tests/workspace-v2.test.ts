import { describe, expect, test } from "bun:test"
import { createRoot } from "solid-js"
import type { ReviewFinding } from "../src/contracts/review"
import { createWorkspaceState } from "../src/ui/state/workspace"

const finding = (id: string, state: ReviewFinding["state"] = "open"): ReviewFinding => ({
  id,
  file: "src/file.ts",
  line: 1,
  severity: "High",
  title: `Finding ${id}`,
  type: "bug",
  context: "context",
  problem: "problem",
  violation: "violation",
  proposedFix: "fix",
  state,
  version: 1,
  createdAt: 1,
  history: [],
  occurrences: [],
})

describe("native review workspace state", () => {
  test("supports batch selection and removes closed findings on reconciliation", () => {
    createRoot((dispose) => {
      const state = createWorkspaceState([finding("CB-0001"), finding("CB-0002")])
      state.selectFindings(["CB-0001", "CB-0002"])
      expect(state.selectedFindings().map((item) => item.id)).toEqual(["CB-0001", "CB-0002"])
      state.reconcile([finding("CB-0001", "fixed"), finding("CB-0002")])
      expect([...state.selectedIds()]).toEqual(["CB-0002"])
      dispose()
    })
  })

  test("keeps custom instructions per finding", () => {
    createRoot((dispose) => {
      const state = createWorkspaceState([finding("CB-0001"), finding("CB-0002")])
      state.setDirective("CB-0001", "Keep the exported API unchanged")
      expect(state.fixDirectives()["CB-0001"]).toBe("Keep the exported API unchanged")
      expect(state.fixDirectives()["CB-0002"]).toBeUndefined()
      dispose()
    })
  })
})
