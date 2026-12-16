import { createHash } from "node:crypto"
import { spawn } from "node:child_process"
import { constants } from "node:fs"
import { lstat, open, realpath } from "node:fs/promises"
import path from "node:path"
import { validateRelativeFile } from "../../../../adapters/driven/git/git.ts"
import type { PatchApplier } from "../../ports/patch-applier.ts"

export const digest = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex")

interface Hunk {
  start: number
  oldCount: number
  newStart: number
  newCount: number
  lines: string[]
}
export interface FilePatch {
  file: string
  hunks: Hunk[]
}

/** Deliberately supports text modifications only; no rename/mode/add/delete/binary operations. */
export function parseExactPatch(diff: string): FilePatch[] {
  if (!diff.endsWith("\n") || diff.includes("\0") || diff.includes("\r") || Buffer.byteLength(diff) > 8 * 1024 * 1024) {
    throw new Error("Patch must be a bounded LF-terminated text unified diff")
  }
  const lines = diff.slice(0, -1).split("\n")
  const files: FilePatch[] = []
  let current: FilePatch | undefined
  let hunk: Hunk | undefined
  let oldPath: string | undefined
  let headerFile: string | undefined
  let headers = 0
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      const match = /^diff --git a\/(.+) b\/\1$/.exec(line)
      if (!match) throw new Error("Patch header paths must name one unchanged file")
      headerFile = match[1]
      validateRelativeFile(headerFile)
      headers += 1
      current = undefined
      hunk = undefined
      oldPath = undefined
      continue
    }
    if (line.startsWith("index ") && !hunk) {
      if (/ (120000|160000)$/.test(line)) throw new Error("Symlink/submodule patches are unsupported")
      continue
    }
    if (line.startsWith("--- ") && !hunk) {
      if (!line.startsWith("--- a/")) throw new Error("Only existing-file text modifications are supported")
      oldPath = line.slice(6)
      validateRelativeFile(oldPath)
      continue
    }
    if (line.startsWith("+++ ") && !hunk) {
      const file = line.slice(6)
      if (!line.startsWith("+++ b/") || file !== oldPath || (headerFile && file !== headerFile))
        throw new Error("Rename/add/delete or mismatched header operations are unsupported")
      if (!headerFile) {
        headerFile = file
        headers += 1
      }
      validateRelativeFile(file)
      if (files.some((item) => item.file === file)) throw new Error("Duplicate file patch")
      current = { file, hunks: [] }
      files.push(current)
      continue
    }
    if (line.startsWith("@@ ")) {
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/.exec(line)
      if (!current || !match) throw new Error("Invalid unified hunk header")
      hunk = {
        start: Number(match[1]),
        oldCount: Number(match[2] ?? 1),
        newStart: Number(match[3]),
        newCount: Number(match[4] ?? 1),
        lines: [],
      }
      current.hunks.push(hunk)
      continue
    }
    if (hunk && [" ", "+", "-"].includes(line[0])) {
      hunk.lines.push(line)
      continue
    }
    throw new Error(`Unsupported patch metadata or operation: ${line.slice(0, 80)}`)
  }
  if (!files.length || files.length !== headers || files.some((file) => !file.hunks.length))
    throw new Error("Patch has no complete text hunks")
  return files
}

export function applyHunksExactly(original: string, file: FilePatch): string {
  if (original.includes("\0") || original.includes("\r") || (original && !original.endsWith("\n"))) {
    throw new Error("Only LF text files with a terminal newline are supported")
  }
  const lines = original ? original.slice(0, -1).split("\n") : []
  const output: string[] = []
  let cursor = 0
  for (const hunk of file.hunks) {
    const at = hunk.oldCount === 0 ? hunk.start : hunk.start - 1
    if (at < cursor || at > lines.length) throw new Error("Overlapping or out-of-range patch hunks")
    output.push(...lines.slice(cursor, at))
    if (hunk.newStart !== (hunk.newCount === 0 ? output.length : output.length + 1))
      throw new Error("Inconsistent new hunk position")
    let oldCount = 0
    let newCount = 0
    let position = at
    for (const line of hunk.lines) {
      const operation = line[0]
      const value = line.slice(1)
      if (operation !== "+") {
        if (lines[position] !== value)
          throw new Error(`Stale content in ${file.file}:${position + 1}; no fuzzy/offset application is allowed`)
        position += 1
        oldCount += 1
      }
      if (operation !== "-") {
        output.push(value)
        newCount += 1
      }
    }
    if (oldCount !== hunk.oldCount || newCount !== hunk.newCount) throw new Error("Incomplete unified diff hunk")
    cursor = position
  }
  output.push(...lines.slice(cursor))
  return output.length ? `${output.join("\n")}\n` : ""
}

export async function readSafeText(directory: string, file: string) {
  validateRelativeFile(file)
  const root = await realpath(directory)
  let current = root
  for (const part of file.split("/")) {
    current = path.join(current, part)
    const info = await lstat(current)
    if (info.isSymbolicLink()) throw new Error(`Symlink patch targets are unsupported: ${file}`)
  }
  const info = await lstat(current)
  if (!info.isFile() || info.size > 8 * 1024 * 1024) throw new Error(`Unsupported patch target: ${file}`)
  const handle = await open(current, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const bytes = await handle.readFile()
    const content = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    return { content, hash: digest(bytes) }
  } finally {
    await handle.close()
  }
}

export async function previewExactPatch(directory: string, diff: string) {
  const files = []
  for (const file of parseExactPatch(diff)) {
    const original = await readSafeText(directory, file.file)
    const updated = applyHunksExactly(original.content, file)
    files.push({ file: file.file, before: original.hash, after: digest(updated) })
  }
  return { diffHash: digest(diff), files }
}

export function gitApply(directory: string, diff: string, check: boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["apply", ...(check ? ["--check"] : []), "--whitespace=nowarn", "-"], {
      cwd: directory,
      stdio: ["pipe", "ignore", "pipe"],
    })
    let errorText = ""
    const timeout = setTimeout(() => child.kill("SIGTERM"), 15_000)
    child.stderr.on("data", (chunk) => {
      if (errorText.length < 8000) errorText += String(chunk)
    })
    child.on("error", (error) => {
      clearTimeout(timeout)
      reject(error)
    })
    child.on("close", (code) => {
      clearTimeout(timeout)
      if (code === 0) resolve()
      else reject(new Error(`Whole-patch ${check ? "preflight" : "application"} failed: ${errorText.trim()}`))
    })
    child.stdin.on("error", () => {})
    child.stdin.end(diff)
  })
}

export function createExactPatchApplier(): PatchApplier {
  return {
    preview: previewExactPatch,
    apply: gitApply,
    async hash(directory, file) {
      return (await readSafeText(directory, file)).hash
    },
  }
}
