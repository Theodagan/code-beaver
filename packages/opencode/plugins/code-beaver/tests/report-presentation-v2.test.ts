import { expect, test } from "bun:test"
import {
  createReviewRecord,
  renderReviewPresentation,
  renderAnchoredReport,
  createReviewRecord as validateReviewInput,
} from "../report.mjs"

const input = () => ({
  scope: { mode: "working-tree" },
  language: "en",
  summary: "Two related defects; source inspection only.",
  steering: { detected: false, files: [], status: "Warn" },
  changes: [],
  findings: [1, 2, 3].map((i) => ({
    file: "file.ts",
    line: i,
    title: `Issue ${i}`,
    severity: "High",
    context: "context",
    problem: "problem",
    violation: "rule",
    fix_suggestion: "fix",
    risks: ["Tokens remain usable"],
  })),
  rootCauses: [{ summary: "Non-atomic replacement", findingIndexes: [0, 1] }],
  testingAdvice: ["Not executed"],
})

test("digest keeps all anchors, separate causes and limits but not full bodies; detailed/export retain evidence", () => {
  const created = createReviewRecord(input()) as any
  expect(created.ok).toBe(true)
  const ids = ["CB-0001", "CB-0002", "CB-0003"]
  const digest = renderReviewPresentation(created.record, ids)
  expect(digest).toContain("Shared cause: Non-atomic replacement (CB-0001, CB-0002)")
  expect(digest).not.toContain("**Context**")
  expect(digest).toContain("Not executed")
  expect(ids.every((id) => digest.includes(id))).toBe(true)
  expect(created.record.exportDocument).toContain("Risks if left unfixed")
  expect(renderReviewPresentation(created.record, ids, "detailed")).toBe(renderAnchoredReport(created.record, ids))
  expect(renderAnchoredReport(created.record, ids)).not.toContain("Shared cause")
  expect(validateReviewInput({ ...input(), rootCauses: [{ summary: "bad", findingIndexes: [0, 9] }] }).ok).toBe(false)
  expect(validateReviewInput({ ...input(), rootCauses: [{ summary: "bad", findingIndexes: [0, 0] }] }).ok).toBe(false)
  expect(validateReviewInput({ ...input(), findings: [{ ...input().findings[0], risks: "not bullets" }] }).ok).toBe(
    false,
  )
})

test("French, clean and large digests keep honest limits without losing findings", () => {
  const clean = createReviewRecord({
    ...input(),
    language: "fr",
    rootCauses: [],
    findings: [],
    clean: { statement: "Aucune anomalie; exécution non vérifiée." },
  }) as any
  expect(renderReviewPresentation(clean.record, [])).toContain("Aucune anomalie")
  const many = createReviewRecord({
    ...input(),
    findings: Array.from({ length: 120 }, (_, i) => ({ ...input().findings[0], title: `Issue ${i}`, line: i + 1 })),
  }) as any
  const ids = Array.from({ length: 120 }, (_, i) => `CB-${String(i + 1).padStart(4, "0")}`)
  expect(renderReviewPresentation(many.record, ids)).toContain("CB-0120")
  expect(renderReviewPresentation(many.record, ids).match(/```code-beaver-finding/g)).toHaveLength(120)
})

test("title-first digest carries real absolute locations and nonzero totals, leaving full exports unchanged", () => {
  const created = createReviewRecord(input()) as any
  const digest = renderReviewPresentation(
    created.record,
    ["CB-0001", "CB-0002", "CB-0003"],
    "digest",
    "scope:0",
    "/work/project",
  )
  expect(digest).toContain("[High] Issue 1\nCB-0001 · /work/project/file.ts:1\nDetails · Discuss · Explain")
  expect(digest).toContain("**Totals: 3 High**")
  expect(digest).not.toContain("0 Low")
  expect(created.record.exportDocument).toContain("**Context**")
  const special = createReviewRecord({
    ...input(),
    rootCauses: [],
    findings: [{ ...input().findings[0], title: "Quote ``` safely", file: "a`#?é.ts" }],
  }) as any
  const specialDigest = renderReviewPresentation(special.record, ["CB-0001"], "digest", "scope:0", "/work")
  expect(specialDigest).toContain("````code-beaver-finding")
  expect(specialDigest).toContain("CB-0001 · /work/a`#?é.ts:1")
})
