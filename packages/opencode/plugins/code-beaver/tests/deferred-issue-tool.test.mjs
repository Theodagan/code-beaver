// T7 focused tests — the standalone `deferred_issue_write` tool transferred into the
// Code Beaver host registration (`deferred-issue-tool.mjs`). Pins the exact schema and
// executor contract from `plugins/local-tools/index.mjs` reusing
// `lib/deferred-issue-write-io.mjs`. No findings/session dependency, no internal
// deferral changes. Deterministic fixtures: real temporary worktrees, no network, no
// sessions, no live workers or browser.

import assert from "node:assert/strict"
import { test } from "node:test"
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { createDeferredIssueTool } from "../src/hosts/opencode/deferred-issue-tool.mjs"

// Exact contract of plugins/local-tools/index.mjs `deferredIssueSchema` (closed schema,
// mode required with create/replace/validate, all optional finding fields).
const localToolsDeferredIssueSchema = {
  type: "object",
  properties: {
    mode: { type: "string", enum: ["create", "replace", "validate"], description: "create: collision-safe new issue. replace: explicit atomic replacement. validate: read-only validation." },
    filePath: { type: "string", description: "Existing docs/issues/<file>.md path required for replace and validate." },
    date: { type: "string", description: "ISO date used for create filenames. Defaults to today's UTC date." },
    title: { type: "string" },
    source: { type: "string" },
    severity: { type: "string", enum: ["High", "Medium", "Low", "unspecified"] },
    type: { type: "string", enum: ["bug", "security", "logic", "standards", "unspecified"] },
    file: { type: "string" },
    line: { type: "string" },
    problem: { type: "string" },
    context: { type: "string" },
    violation: { type: "string" },
    fixSuggestion: { type: "string" },
  },
  required: ["mode"],
  additionalProperties: false,
}

const issueArgs = (overrides = {}) => ({
  mode: "create",
  date: "2026-09-21",
  title: "Test finding",
  file: "src/example.ts",
  line: "42",
  problem: "Something is wrong",
  context: "evidence",
  violation: "rule",
  fixSuggestion: "fix it",
  ...overrides,
})

async function worktree() {
  return mkdtemp(join(tmpdir(), "beaver-deferred-issue-"))
}

test("the tool keeps its unchanged name, description and closed deferred-issue schema", () => {
  const tool = createDeferredIssueTool("/anything")
  assert.equal(tool.name, "deferred_issue_write")
  assert.equal(tool.description, "Render, validate, and safely write deferred review findings under docs/issues.")
  assert.deepEqual(tool.input, localToolsDeferredIssueSchema)
})

test("the factory depends only on a directory — no findings/session prerequisites", () => {
  assert.equal(createDeferredIssueTool.length, 1, "single directory argument, no session or finding service")
})

test("create writes a collision-safe issue under docs/issues with deterministic filename", async () => {
  const dir = await worktree()
  try {
    const tool = createDeferredIssueTool(dir)
    const result = JSON.parse((await tool.execute(issueArgs(), {})).content)
    assert.equal(result.status, "written")
    assert.equal(result.path, "docs/issues/2026-09-21-code-beaver-test-finding.md")
    const content = await readFile(join(dir, result.path), "utf8")
    assert.match(content, /^# Test finding$/m)
    assert.match(content, /^- \*\*Status\*\*: Deferred/m)
    assert.match(content, /^- \*\*File\*\*: `src\/example\.ts`$/m)
    assert.match(content, /^## Problem/m)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("a second create for the same title/date allocates the next suffix instead of colliding", async () => {
  const dir = await worktree()
  try {
    const tool = createDeferredIssueTool(dir)
    const first = JSON.parse((await tool.execute(issueArgs(), {})).content)
    const second = JSON.parse((await tool.execute(issueArgs(), {})).content)
    assert.equal(first.status, "written")
    assert.equal(second.status, "written")
    assert.equal(second.path, "docs/issues/2026-09-21-code-beaver-test-finding-2.md")
    assert.match(second.path, /-2\.md$/)
    assert.equal(second.warnings.length, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("replace rewrites only an existing issue file atomically and validate agrees", async () => {
  const dir = await worktree()
  try {
    await mkdir(join(dir, "docs", "issues"), { recursive: true })
    const existing = join(dir, "docs", "issues", "2026-01-01-code-beaver-old.md")
    await writeFile(existing, "# Original\n", "utf8")
    const tool = createDeferredIssueTool(dir)
    const raw = await tool.execute(issueArgs({ mode: "replace", filePath: "docs/issues/2026-01-01-code-beaver-old.md" }), {})
    const replaced = JSON.parse(raw.content)
    assert.equal(replaced.status, "replaced")
    const content = await readFile(existing, "utf8")
    assert.match(content, /^# Test finding$/m)
    assert.ok(!content.includes("Original"))
    assert.deepEqual(await readdir(join(dir, "docs", "issues")), ["2026-01-01-code-beaver-old.md"], "no temp leftovers")
    const validated = JSON.parse((await tool.execute({ mode: "validate", filePath: "docs/issues/2026-01-01-code-beaver-old.md" }, {})).content)
    assert.equal(validated.valid, true)
    assert.equal(validated.path, "docs/issues/2026-01-01-code-beaver-old.md")
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("replace and validate report not_found for missing issue files", async () => {
  const dir = await worktree()
  try {
    const tool = createDeferredIssueTool(dir)
    for (const mode of ["replace", "validate"]) {
      const result = JSON.parse((await tool.execute(issueArgs({ mode, filePath: "docs/issues/absent.md" }), {})).content)
      assert.equal(result.status, "not_found")
      assert.match(result.errors[0].message, /Issue file not found/)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("invalid render input returns the structured invalid contract without writing", async () => {
  const dir = await worktree()
  try {
    const tool = createDeferredIssueTool(dir)
    const result = JSON.parse((await tool.execute(issueArgs({ title: undefined }), {})).content)
    assert.equal(result.status, "invalid")
    assert.match(result.errors[0].message, /title is required/)
    const issuesRoot = join(dir, "docs", "issues")
    const listing = await readdir(issuesRoot, { withFileTypes: true }).catch(() => [])
    const files = listing.filter((entry) => entry.isFile()).map((entry) => entry.name)
    assert.deepEqual(files, [], "no issue file is written for invalid input")
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("paths outside docs/issues or the worktree are rejected (containment safety)", async () => {
  // Compare only this test's parent directory, not the shared OS temp directory where
  // parallel installer fixtures and unrelated applications can create or remove files.
  const parent = await mkdtemp(join(tmpdir(), "deferred-issue-containment-"))
  const dir = join(parent, "worktree")
  await mkdir(dir)
  try {
    await writeFile(join(dir, "outside.md"), "keep me", "utf8")
    const before = await readdir(parent)
    const tool = createDeferredIssueTool(dir)
    const absolute = JSON.parse((await tool.execute(issueArgs({ mode: "replace", filePath: "/etc/absent.md" }), {})).content)
    assert.equal(absolute.status, "invalid")
    assert.match(absolute.errors[0].message, /filePath must be relative to the active worktree\./)
    const escape = JSON.parse((await tool.execute(issueArgs({ mode: "replace", filePath: "../outside.md" }), {})).content)
    assert.equal(escape.status, "invalid")
    assert.match(escape.errors[0].message, /within the active worktree\./)
    const subdirectory = JSON.parse((await tool.execute(issueArgs({ mode: "replace", filePath: "docs/issues/sub/extra.md" }), {})).content)
    assert.equal(subdirectory.status, "invalid")
    assert.equal(await readFile(join(dir, "outside.md"), "utf8"), "keep me", "existing files stay untouched")
    assert.deepEqual(await readdir(parent), before, "nothing written outside the worktree")
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})
