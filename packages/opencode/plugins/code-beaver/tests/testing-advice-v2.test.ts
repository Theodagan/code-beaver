// Issue #11: testing advice items may carry a command to run and/or a prompt for an agent.
import { describe, expect, test } from "bun:test"
import { createReviewRecord } from "../report.mjs"
import { adviceDispatchPrompt, adviceItem, adviceLine, actionable, validateAdvice } from "../src/contracts/testing-advice.ts"

const report = (testingAdvice: unknown) => ({
  scope: { mode: "working-tree", label: "Captured uncommitted" },
  language: "en",
  summary: "One risky parse.",
  steering: { detected: false, files: [], status: "Warn" },
  changes: [{ file: "src/a.ts", purpose: "parse input" }],
  findings: [{ file: "src/a.ts", line: 1, title: "Parse can throw", severity: "High", type: "bug", context: "JSON.parse(x)", problem: "throws", violation: "handle input", fix_suggestion: "guard it" }],
  testingAdvice,
})

describe("actionable testing advice", () => {
  test("plain and actionable items are accepted, kept and rendered with their command", () => {
    const created = createReviewRecord(report(["Run the suite", { label: "Malformed input", command: "bun test parse", prompt: "Add a test for {bad" }]))
    expect(created.ok).toBe(true)
    if (!created.ok) return
    expect(created.record.testingAdvice[1]).toEqual({ label: "Malformed input", command: "bun test parse", prompt: "Add a test for {bad" })
    expect(created.record.report).toContain("- Malformed input\n  - `bun test parse`\n  - Add a test for {bad")
  })

  test("each malformed item is refused with its own reason", () => {
    const created = createReviewRecord(report([{ label: "x" }, { label: "y", command: "a\nb" }, { label: "z", prompt: "p", other: 1 }]))
    expect(created.ok).toBe(false)
    expect(validateAdvice([{ label: "x" }, { label: "y", command: "a\nb" }, { label: "z", prompt: "p", other: 1 }, 4])).toHaveLength(4)
    expect(validateAdvice(["ok", { label: "Run", command: "make test" }])).toEqual([])
  })

  test("lines for digests and dispatch packets, and the prompt that sends checks to an agent", () => {
    expect(adviceLine({ label: "Malformed input", command: "bun test parse" })).toBe("Malformed input (`bun test parse`)")
    expect(adviceLine("Run the suite")).toBe("Run the suite")
    const items = ["plain", { label: "A", command: "bun test a" }, { label: "B", prompt: "Write a fuzz test" }].map(adviceItem).filter(actionable)
    expect(items.map((i) => i.index)).toEqual([1, 2])
    const prompt = adviceDispatchPrompt("cheery-ibis", items, "/repo")
    expect(prompt).toContain("2 testing checks")
    expect(prompt).toContain("    bun test a")
    expect(prompt).toContain("## Check 2 (advice #3)")
    expect(prompt).toContain("never mark findings resolved")
  })
})
