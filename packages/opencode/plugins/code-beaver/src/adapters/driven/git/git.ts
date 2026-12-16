// Shared driven technology: Git process access and checkout-relative path safety.
// Knows no module and implements no port; module driven adapters build on it.
import { execFile } from "node:child_process"
import path from "node:path"

export interface GitResult {
  stdout: string
  code: number
}
export type RunGit = (directory: string, args: string[]) => Promise<GitResult>

// Capture currently keeps multiple patch copies in memory; bound each Git response and
// the combined review patch to avoid unbounded memory use while supporting large diffs.
export const MAX_GIT_OUTPUT_BYTES = 64 * 1024 * 1024

/** No shell interpolation, external diff, textconv, or network access. */
export const runGit: RunGit = (directory, args) =>
  new Promise((resolve, reject) => {
    execFile(
      "git",
      ["-c", "core.quotePath=false", ...args],
      {
        cwd: directory,
        encoding: "utf8",
        timeout: 15_000,
        maxBuffer: MAX_GIT_OUTPUT_BYTES,
      },
      (error, stdout) => {
        if (error && error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
          return reject(
            new Error("Review Git output exceeds the 64 MiB limit. Narrow the review scope or select fewer files."),
          )
        if (error && typeof error.code !== "number") return reject(error)
        resolve({ stdout, code: error ? (error.code as number) : 0 })
      },
    )
  })

export function validateRelativeFile(file: string) {
  if (
    !file ||
    /[\x00-\x1f\x7f]/.test(file) ||
    file.includes("\\") ||
    file.startsWith("-") ||
    path.isAbsolute(file) ||
    file.split("/").some((part) => part === ".." || part === "." || !part) ||
    file.split("/").some((part) => part.toLowerCase() === ".git")
  ) {
    throw new Error(`Unsafe checkout-relative path: ${file}`)
  }
}
