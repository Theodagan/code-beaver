// Shared deferred-issue write boundary. Both the tool and Code Beaver use the
// same renderer, containment checks, collision handling and result contract.
import path from "node:path"
import { randomUUID } from "node:crypto"
import { readFile, rename, unlink, writeFile } from "node:fs/promises"
import { buildDeferredIssueFilename, renderDeferredIssue, resolveDeferredIssuePath, validateDeferredIssue } from "./deferred-issue-write-core.mjs"
import { ensureSafeDirectoryChain, ensureSafeExistingFile } from "./safe-worktree-path.mjs"

async function readIssue(filePath) {
  return readFile(filePath, "utf8").catch((error) => {
    if (error?.code === "ENOENT") return undefined
    throw error
  })
}
async function atomicReplace(targetPath, content) {
  const tmpPath = `${targetPath}.tmp.deferred-issue-write-${randomUUID()}`
  try {
    await writeFile(tmpPath, content, { encoding: "utf8", flag: "wx" })
    await rename(tmpPath, targetPath)
  } finally { await unlink(tmpPath).catch(() => undefined) }
}
const invalid = (message) => JSON.stringify({ status: "invalid", errors: [{ message: message ?? "Invalid input." }] }, null, 2)
const notFound = (filePath) => JSON.stringify({ status: "not_found", path: filePath, errors: [{ message: `Issue file not found: ${filePath}` }] }, null, 2)

export async function executeDeferredIssueWrite(args, worktree) {
  if (args.mode === "validate") {
    const resolved = resolveDeferredIssuePath(worktree, args.filePath)
    if (resolved.status !== "resolved") return invalid(resolved.error)
    const safeFile = await ensureSafeExistingFile(worktree, resolved.path)
    if (safeFile.status === "invalid") return invalid(safeFile.error)
    if (safeFile.status === "not_found") return notFound(resolved.relativePath)
    const content = await readIssue(resolved.path)
    if (content === undefined) return notFound(resolved.relativePath)
    return JSON.stringify({ ...validateDeferredIssue(content), path: resolved.relativePath }, null, 2)
  }
  const rendered = renderDeferredIssue({ title: args.title, source: args.source, severity: args.severity, type: args.type, file: args.file, line: args.line, problem: args.problem, context: args.context, violation: args.violation, fixSuggestion: args.fixSuggestion })
  if (rendered.status !== "ok") return JSON.stringify(rendered, null, 2)
  if (args.mode === "replace") {
    const resolved = resolveDeferredIssuePath(worktree, args.filePath)
    if (resolved.status !== "resolved") return invalid(resolved.error)
    const safeFile = await ensureSafeExistingFile(worktree, resolved.path)
    if (safeFile.status === "invalid") return invalid(safeFile.error)
    if (safeFile.status === "not_found") return notFound(resolved.relativePath)
    if (await readIssue(resolved.path) === undefined) return notFound(resolved.relativePath)
    await atomicReplace(resolved.path, rendered.newContent)
    return JSON.stringify({ status: "replaced", path: resolved.relativePath, warnings: rendered.warnings }, null, 2)
  }
  const date = args.date ?? new Date().toISOString().slice(0, 10)
  const issuesRoot = path.resolve(worktree, "docs", "issues")
  const safeDirectory = await ensureSafeDirectoryChain(worktree, issuesRoot, { create: true })
  if (safeDirectory.status !== "safe") return invalid(safeDirectory.error)
  for (let suffix = 1; suffix <= 10_000; suffix += 1) {
    const filename = buildDeferredIssueFilename({ title: rendered.normalized.title, date, suffix })
    if (!filename) return invalid("date must be a valid ISO date in YYYY-MM-DD format.")
    const targetPath = path.join(issuesRoot, filename)
    try {
      await writeFile(targetPath, rendered.newContent, { encoding: "utf8", flag: "wx" })
      return JSON.stringify({ status: "written", path: path.relative(worktree, targetPath), warnings: rendered.warnings }, null, 2)
    } catch (error) { if (error?.code !== "EEXIST") throw error }
  }
  return JSON.stringify({ status: "conflict", errors: [{ message: "Could not allocate an available deferred issue filename." }] }, null, 2)
}
