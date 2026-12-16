import { lstat, mkdir } from "node:fs/promises"
import path from "node:path"

function errorCode(error) {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined
}

export async function ensureSafeDirectoryChain(worktree, targetDirectory, { create = false } = {}) {
  const root = path.resolve(worktree)
  const target = path.resolve(targetDirectory)
  const relative = path.relative(root, target)
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    return { status: "invalid", error: "Target directory escapes the active worktree." }
  }

  let current = root
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment)
    let stats
    try {
      stats = await lstat(current)
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error
      if (!create) return { status: "not_found", error: `Directory not found: ${path.relative(root, current)}` }
      try {
        await mkdir(current)
      } catch (mkdirError) {
        if (errorCode(mkdirError) !== "EEXIST") throw mkdirError
      }
      stats = await lstat(current)
    }

    if (stats.isSymbolicLink()) {
      return { status: "invalid", error: `Symbolic links are not allowed in managed output paths: ${path.relative(root, current)}` }
    }
    if (!stats.isDirectory()) {
      return { status: "invalid", error: `Managed output parent is not a directory: ${path.relative(root, current)}` }
    }
  }
  return { status: "safe" }
}

export async function ensureSafeExistingFile(worktree, targetPath) {
  const directory = await ensureSafeDirectoryChain(worktree, path.dirname(targetPath))
  if (directory.status !== "safe") return directory
  try {
    const stats = await lstat(targetPath)
    if (stats.isSymbolicLink()) return { status: "invalid", error: "Managed output files must not be symbolic links." }
    if (!stats.isFile()) return { status: "invalid", error: "Managed output path is not a regular file." }
    return { status: "safe" }
  } catch (error) {
    if (errorCode(error) === "ENOENT") return { status: "not_found", error: "Managed output file was not found." }
    throw error
  }
}
