import { describe, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import os from "node:os"
import { wireReviewService as createReviewService } from "../src/main/services"
import { createCheckoutStore } from "../src/modules/findings/adapters/driven/checkout-store.adapter"
import { runGit } from "../src/adapters/driven/git/git"
import { checkout, draft, fakeHost } from "./helpers-v2"
import { createReviewRecord } from "../report.mjs"

async function fixture(work: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "code-beaver-launch-"))
  try {
    for (const args of [
      ["init"],
      ["config", "user.email", "fixture@example.invalid"],
      ["config", "user.name", "Fixture"],
    ])
      await runGit(directory, args)
    await writeFile(path.join(directory, "file.txt"), "before\n")
    await runGit(directory, ["add", "file.txt"])
    await runGit(directory, ["commit", "-m", "base"])
    await writeFile(path.join(directory, "file.txt"), "after\n")
    await work(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

describe("snapshot-bound manual review", () => {
  test("large all-changes preview and launch retain the complete matching snapshot", async () => {
    await fixture(async (directory) => {
      await writeFile(path.join(directory, "file.txt"), `${"x".repeat(1000)}\n`.repeat(34_000))
      const setup = fakeHost(directory)
      const context = { ...checkout, canonicalDirectory: directory }
      const store = createCheckoutStore(setup.storage, () => 100)
      await store.mutate(context, undefined, (state) => {
        state.settings.base = "HEAD"
      })
      const reviews = createReviewService(setup.host, setup.storage, () => 100)
      const preview = await reviews.preview(context, { sessionID: "parent", scope: "all-vs-base" })
      expect(Buffer.byteLength(preview.capturedPatch)).toBeGreaterThan(32 * 1024 * 1024)
      const request = await reviews.start(context, {
        sessionID: "parent",
        actionID: "large",
        scope: "all-vs-base",
        expectedFingerprint: preview.sourceFingerprint,
      })
      expect(request.snapshot?.sourceFingerprint).toBe(preview.sourceFingerprint)
      expect(request.snapshot?.capturedPatch).toBe(preview.capturedPatch)
      expect(setup.prompts).toHaveLength(1)
    })
  }, 120_000)

  test("publishes numeric, ranged and descriptive locations unchanged end to end", async () => {
    await fixture(async (directory) => {
      const setup = fakeHost(directory)
      const context = { ...checkout, canonicalDirectory: directory }
      const reviews = createReviewService(setup.host, setup.storage, () => 100)
      const store = createCheckoutStore(setup.storage, () => 100)
      await store.mutate(context, undefined, (state) => {
        state.settings.findingRetentionDays = 45
        state.settings.reviewDissolveDays = 7
      })
      const request = await reviews.start(context, {
        sessionID: "parent",
        actionID: "locations",
        scope: "uncommitted",
        name: "Location review",
        instructions: "Location handling",
      })
      const { proposedFix, ...finding } = draft
      const locations = [1, "237–268", "  function validate(input)  "]
      const result = await reviews.publish(context, "parent", {
        requestID: request.id,
        sourceFingerprint: request.snapshot!.sourceFingerprint,
        report: {
          scope: { mode: "working-tree" },
          language: "en",
          summary: "Location fixture",
          steering: { detected: false, files: [], status: "Warn" },
          changes: [{ file: "file.txt", purpose: "Update" }],
          findings: locations.map((line, index) => ({
            ...finding,
            line,
            title: `Location ${index}`,
            fix_suggestion: proposedFix,
          })),
        },
      })
      const state = await createCheckoutStore(setup.storage, () => 100).get(context)
      expect(state.reviews[0]!.findings.map((item) => item.line)).toEqual(locations)
      expect(state.findings.map((item) => item.line)).toEqual(locations)
      expect(state.reviews[0]!.name).toBe("Location review")
      expect(state.reviews[0]!.focus).toBe("Location handling")
      expect(state.reviews[0]!.expiresAt).toBe(100 + 45 * 86_400_000)
      expect(state.reviews[0]!.dissolveAt).toBe(100 + 7 * 86_400_000)
      expect(result.report).toContain("237–268")
      expect(result.report).toContain("function validate(input)")
    })
  })

  test("reserves once, prompts the CURRENT session and never creates a child or recaptures", async () => {
    await fixture(async (directory) => {
      const setup = fakeHost(directory)
      const context = { ...checkout, canonicalDirectory: directory }
      const reviews = createReviewService(setup.host, setup.storage, () => 100)
      const launch = { sessionID: "parent", actionID: "review-1", scope: "uncommitted" as const }
      const request = await reviews.start(context, launch)
      expect((await reviews.start(context, launch)).id).toBe(request.id)
      expect(request.status).toBe("queued")
      expect(request).not.toHaveProperty("childSessionId")
      expect(setup.created).toEqual([])
      expect(setup.switches).toEqual([{ sessionID: "parent", agent: "Sherlock" }])
      expect(setup.prompts).toHaveLength(1)
      const prompt = setup.prompts[0]
      expect(prompt).toMatchObject({ sessionID: "parent", delivery: "queue" })
      expect(prompt.text).toContain("Load the code-beaver-review skill")
      expect(prompt.text).toContain(`Code Beaver request ID: ${request.id}`)
      expect(prompt.text).toContain(`code_beaver_review_source with requestID=${request.id}`)
      expect(prompt.text).toContain(request.snapshot!.sourceFingerprint)
      const captured = await reviews.readSource(context, request.id, "parent")
      await expect(reviews.readSource(context, request.id, "other")).rejects.toThrow("another session")
      await writeFile(path.join(directory, "file.txt"), "later unrelated work\n")
      const { proposedFix, ...finding } = draft
      await reviews.publish(context, "parent", {
        requestID: request.id,
        sourceFingerprint: captured.sourceFingerprint,
        report: {
          scope: { mode: "working-tree" },
          language: "en",
          summary: "Review fixture",
          steering: { detected: false, files: [], status: "Warn" },
          changes: [{ file: "file.txt", purpose: "Update output" }],
          findings: [{ ...finding, fix_suggestion: proposedFix }],
        },
      })
      const state = await createCheckoutStore(setup.storage, () => 100).get(context)
      expect(state.reviews[0]?.capturedPatch).toBe(captured.capturedPatch)
      expect(state.reviews[0]?.capturedPatch).not.toContain("later unrelated work")
      expect(state.reviewRequests[0]?.status).toBe("completed")
    })
  })

  test("/code-beaver conversation request: prompt requires capture before analysis", async () => {
    await fixture(async (directory) => {
      const setup = fakeHost(directory)
      const context = { ...checkout, canonicalDirectory: directory }
      const reviews = createReviewService(setup.host, setup.storage, () => 100)
      const request = await reviews.start(context, {
        sessionID: "parent",
        actionID: "conversation",
        scope: "conversation",
        instructions: "Focus on the parser",
      })
      expect(setup.created).toEqual([])
      expect(setup.prompts[0].text).toContain(`code_beaver_review_capture with requestID=${request.id}`)
      expect(setup.prompts[0].text).toContain("BEFORE analysis")
      expect(setup.prompts[0].text).not.toContain('kind "audit"')
      expect(setup.prompts[0].text).toContain("Focus on the parser")
      // Capturing without requestID fills the session's open conversation request.
      const captured = await reviews.capture(context, "parent", { scope: "uncommitted" })
      expect(captured.requestID).toBe(request.id)
    })
  })

  test("a stopped turn frees the session's active request, but not a newer one", async () => {
    await fixture(async (directory) => {
      const setup = fakeHost(directory)
      const context = { ...checkout, canonicalDirectory: directory }
      const reviews = createReviewService(setup.host, setup.storage, () => 100)
      const request = await reviews.start(context, { sessionID: "parent", actionID: "r1", scope: "uncommitted" })
      expect(await reviews.endActive(context, "other", 200, "was stopped")).toEqual([])
      expect(await reviews.endActive(context, "parent", 50, "was stopped")).toEqual([])
      expect(await reviews.endActive(context, "parent", 200, "was stopped")).toEqual([request.id])
      const after = await createCheckoutStore(setup.storage, () => 100).get(context)
      expect(after.reviewRequests[0]).toMatchObject({ status: "cancelled" })
      expect(after.reviewRequests[0]!.message).toContain("was stopped")
      expect(await reviews.endActive(context, "parent", 200, "was stopped")).toEqual([])
    })
  })

  test("cancellation marks the request, never interrupts the conversation, and refuses a late publication", async () => {
    await fixture(async (directory) => {
      const setup = fakeHost(directory)
      const interrupts: unknown[] = []
      ;(setup.host.session as any).interrupt = async (input: unknown) => interrupts.push(input)
      const context = { ...checkout, canonicalDirectory: directory }
      const reviews = createReviewService(setup.host, setup.storage, () => 100)
      const input = { sessionID: "parent", actionID: "review-1", scope: "uncommitted" as const }
      const request = await reviews.start(context, input)
      expect(await reviews.cancel(context, "parent", request.id, true)).toEqual({ cancelled: true })
      expect(interrupts).toEqual([])
      expect((await reviews.start(context, input)).status).toBe("cancelled")
      expect(setup.prompts).toHaveLength(1)
      await expect(reviews.readSource(context, request.id, "parent")).rejects.toThrow("cancelled")
      const { proposedFix, ...finding } = draft
      await expect(
        reviews.publish(context, "parent", {
          requestID: request.id,
          sourceFingerprint: request.snapshot!.sourceFingerprint,
          report: {
            scope: { mode: "working-tree" },
            language: "en",
            summary: "Late",
            steering: { detected: false, files: [], status: "Warn" },
            changes: [{ file: "file.txt", purpose: "Update" }],
            findings: [{ ...finding, fix_suggestion: proposedFix }],
          },
        }),
      ).rejects.toThrow("cancelled")
    })
  })

  test("preview returns per-file +/− stats", async () => {
    await fixture(async (directory) => {
      const setup = fakeHost(directory)
      const context = { ...checkout, canonicalDirectory: directory }
      await writeFile(path.join(directory, "new.txt"), "a\nb\nc\n")
      const reviews = createReviewService(setup.host, setup.storage, () => 100)
      const preview = await reviews.preview(context, { sessionID: "parent", scope: "uncommitted" })
      expect(preview.files).toEqual([
        { path: "file.txt", added: 1, removed: 1 },
        { path: "new.txt", added: 3, removed: 0 },
      ])
      expect(setup.prompts).toEqual([])
    })
  })
})

const report = (overrides: Record<string, unknown> = {}) => {
  const { proposedFix, ...finding } = draft
  return {
    scope: { mode: "working-tree" },
    language: "en",
    summary: "Chat review",
    steering: { detected: false, files: [], status: "Warn" },
    changes: [{ file: "file.txt", purpose: "Update output" }],
    findings: [
      { ...finding, fix_suggestion: proposedFix },
      { ...finding, severity: "Low", title: "Second", problem: "Another problem", fix_suggestion: "Do it" },
    ],
    testingAdvice: ["Run the fixture"],
    ...overrides,
  }
}

describe("every Code Beaver review publishes", () => {
  test("a chat review captures without requestID, then publishes with the returned request", async () => {
    await fixture(async (directory) => {
      const setup = fakeHost(directory)
      const context = { ...checkout, canonicalDirectory: directory }
      const reviews = createReviewService(setup.host, setup.storage, () => 100)
      const captured = await reviews.capture(context, "parent", { scope: "uncommitted" })
      expect(captured.requestID).toMatch(/^review-request-/)
      expect(captured.changedFiles).toEqual(["file.txt"])
      // Repeating the same capture is idempotent.
      expect((await reviews.capture(context, "parent", { scope: "uncommitted" })).requestID).toBe(captured.requestID)
      await expect(reviews.publish(context, "parent", { report: report() })).rejects.toThrow(
        "code_beaver_review_capture before analysis",
      )
      const result = await reviews.publish(context, "parent", {
        requestID: captured.requestID,
        sourceFingerprint: captured.sourceFingerprint,
        report: report(),
      })
      expect(result.ids).toEqual(["CB-0001", "CB-0002"])
      expect(result.kind).toBe("review")
      const state = await createCheckoutStore(setup.storage, () => 100).get(context)
      expect(state.reviewRequests.map((request) => request.status)).toEqual(["completed"])
      expect(state.reviews[0]!.testingAdvice).toEqual(["Run the fixture"])
      expect(state.findings.map((finding) => [finding.id, finding.state, finding.fixChoice])).toEqual([
        ["CB-0001", "open", "recommended"],
        ["CB-0002", "open", "recommended"],
      ])
      expect(setup.prompts).toEqual([])
      expect(setup.created).toEqual([])
    })
  })

  test("a newer capture supersedes the session's previous active request", async () => {
    await fixture(async (directory) => {
      const setup = fakeHost(directory)
      const context = { ...checkout, canonicalDirectory: directory }
      const reviews = createReviewService(setup.host, setup.storage, () => 100)
      const first = await reviews.capture(context, "parent", { scope: "uncommitted" })
      await writeFile(path.join(directory, "file.txt"), "changed again\n")
      const second = await reviews.capture(context, "parent", { scope: "uncommitted" })
      expect(second.requestID).not.toBe(first.requestID)
      const state = await createCheckoutStore(setup.storage, () => 100).get(context)
      expect(state.reviewRequests.find((request) => request.id === first.requestID)?.status).toBe("cancelled")
    })
  })

  test("retired publication kinds cannot bypass captured-review admission", async () => {
    await fixture(async (directory) => {
      const setup = fakeHost(directory)
      const context = { ...checkout, canonicalDirectory: directory }
      const reviews = createReviewService(setup.host, setup.storage, () => 100)
      const audit = report({
        scope: { mode: "no-diff", label: "Parser audit" },
        changes: [],
        findings: [
          {
            file: "src/parser.ts",
            line: "N/A — no diff",
            severity: "Medium",
            type: "logic",
            title: "Unchecked token",
            context: "N/A — audit of existing code",
            problem: "Tokens are not validated",
            violation: "Validate input",
            fix_suggestion: "Validate tokens",
          },
        ],
      })
      await expect(
        reviews.publish(context, "parent", { kind: "audit", requestID: "x", sourceFingerprint: "y", report: audit }),
      ).rejects.toThrow("captured reviews only")
      await expect(reviews.publish(context, "parent", { kind: "audit", report: audit } as never)).rejects.toThrow(
        "captured reviews only",
      )
      const state = await createCheckoutStore(setup.storage, () => 100).get(context)
      expect(state.revision).toBe(0)
      expect(state.reviews).toEqual([])
      expect(state.reviewRequests).toEqual([])
      expect(state.findings).toEqual([])
    })
  })

  test("golden: publish Markdown inserts one anchor block before each finding heading and changes nothing else", async () => {
    await fixture(async (directory) => {
      const setup = fakeHost(directory)
      const context = { ...checkout, canonicalDirectory: directory }
      const reviews = createReviewService(setup.host, setup.storage, () => 100)
      const captured = await reviews.capture(context, "parent", { scope: "uncommitted" })
      const input = report({ date: "2026-10-25" })
      const result = await reviews.publish(context, "parent", {
        requestID: captured.requestID,
        sourceFingerprint: captured.sourceFingerprint,
        report: input,
        presentation: "detailed",
      })
      const plain = createReviewRecord({
        ...input,
        scope: {
          mode: "working-tree",
          range: "HEAD",
          label: `Captured uncommitted; fingerprint ${captured.sourceFingerprint}`,
        },
      })
      expect(plain.ok).toBe(true)
      expect(result.report).toContain(`scope:${context.checkoutId}`)
      result.report = result.report.replace(/\nscope:[a-f0-9]{64}(?::\d+)?/g, "")
      // One review-level button leads the report; its name is a unique 2–3 word identifier.
      const reviewBlock =
        /^```code-beaver-finding\n\[Review\] ([a-z]+(?:-[a-z]+){1,2})\n(review-[a-f0-9]+)\nToggle summary\n```\n\n/
      const named = reviewBlock.exec(result.report)
      expect(named).not.toBeNull()
      expect(named![2]).toBe(result.reviewId)
      expect(named![1]).not.toMatch(/uncommitted|base/)
      result.report = result.report.replace(reviewBlock, "")
      const anchors = /```code-beaver-finding\n(CB-\d{4})\n```\n/g
      expect([...result.report.matchAll(anchors)].map((match) => match[1])).toEqual(["CB-0001", "CB-0002"])
      expect(result.report.replace(anchors, "")).toBe((plain as { record: { report: string } }).record.report)
      expect(result.report).toBe(`# Code Review

## Summary

> Chat review

## Steering Compliance

- **Steering Docs**: No
- **Files Loaded**: none
- **Status**: Warn

## Changes Overview

| File | Purpose |
|------|---------|
| file.txt | Update output |

## Findings

\`\`\`code-beaver-finding
CB-0001
\`\`\`
### High - file.txt: Incorrect branch

- **Context**:
  - \`file.txt:1\`: \`before\`
- **Problem**: Wrong output
- **Violation**: Required output
- **Fix Suggestion**:
  Use after

\`\`\`code-beaver-finding
CB-0002
\`\`\`
### Low - file.txt: Second

- **Context**:
  - \`file.txt:1\`: \`before\`
- **Problem**: Another problem
- **Violation**: Required output
- **Fix Suggestion**:
  Do it

## Testing Advice

- Run the fixture`)
    })
  })
})

describe("no-diff snapshot review", () => {
  test("starts from chat, accepts findings on any existing file, rejects missing ones, and keeps no patch", async () => {
    await fixture(async (directory) => {
      await writeFile(path.join(directory, "untouched.ts"), "export const zoom = 1\n")
      await runGit(directory, ["add", "untouched.ts"])
      await runGit(directory, ["commit", "-m", "more"])
      await runGit(directory, ["checkout", "--", "file.txt"])
      const setup = fakeHost(directory)
      const context = { ...checkout, canonicalDirectory: directory }
      const reviews = createReviewService(setup.host, setup.storage, () => 100)
      const request = await reviews.start(context, {
        sessionID: "parent",
        actionID: "snapshot",
        scope: "snapshot",
        instructions: "zoom dates",
      })
      expect(request.snapshot?.scope.mode).toBe("snapshot")
      expect(request.snapshot?.capturedPatch).toBe("")
      expect(request.snapshot?.changedFiles).toEqual([])
      expect(setup.prompts[0]!.text).toContain("no-diff review")
      const { proposedFix, ...finding } = draft
      const report = (file: string) => ({
        scope: { mode: "working-tree" },
        language: "en",
        summary: "No-diff fixture",
        steering: { detected: false, files: [], status: "Warn" },
        changes: [],
        findings: [{ ...finding, file, fix_suggestion: proposedFix }],
      })
      const input = { requestID: request.id, sourceFingerprint: request.snapshot!.sourceFingerprint }
      await expect(reviews.publish(context, "parent", { ...input, report: report("missing.ts") })).rejects.toThrow(
        "does not exist",
      )
      await expect(reviews.publish(context, "parent", { ...input, report: report("../escape.ts") })).rejects.toThrow(
        "not a valid checkout path",
      )
      const result = await reviews.publish(context, "parent", { ...input, report: report("untouched.ts") })
      expect(result.ids).toHaveLength(1)
      const state = await createCheckoutStore(setup.storage, () => 100).get(context)
      expect(state.reviews[0]!.scope.mode).toBe("snapshot")
      expect(state.findings[0]!.file).toBe("untouched.ts")
    })
  })
})
