import type { FileChangeStats } from "../../../contracts/review"

/**
 * Per-file added/removed line counts from a captured unified patch (`git diff` output).
 * Pure: counts only hunk body lines, so `+++`/`---` file headers are never counted.
 */
export function fileStats(patch: string): FileChangeStats[] {
  const stats: FileChangeStats[] = []
  let current: FileChangeStats | undefined
  let inHunk = false
  for (const line of patch.split("\n")) {
    const header = /^diff --git a\/(.+) b\/\1$/.exec(line)
    if (header) {
      current = { path: header[1]!, added: 0, removed: 0 }
      stats.push(current)
      inHunk = false
      continue
    }
    if (!current) continue
    if (line.startsWith("@@")) inHunk = true
    else if (!inHunk) continue
    else if (line.startsWith("+")) current.added += 1
    else if (line.startsWith("-")) current.removed += 1
  }
  return stats
}
