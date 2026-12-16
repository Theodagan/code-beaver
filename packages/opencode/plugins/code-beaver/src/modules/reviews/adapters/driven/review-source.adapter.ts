import { createHash } from "node:crypto"
import { lstat, readdir, realpath, open } from "node:fs/promises"
import { constants } from "node:fs"
import path from "node:path"
import type { CapturedReviewSource } from "../../../../contracts/review"
import { MAX_GIT_OUTPUT_BYTES, runGit, validateRelativeFile, type RunGit } from "../../../../adapters/driven/git/git.ts"
import type { SourceCapture, SourceCaptureInput } from "../../ports/source-capture.ts"

/** Generated reports and explainers are never evidence in a review of their own checkout. */
const OWN_DIRECTORY = ":(exclude).code-beaver"

async function safeTextPath(directory: string, file: string) {
  validateRelativeFile(file)
  let current = directory
  for (const part of file.split("/")) {
    current = path.join(current, part)
    const stat = await lstat(current)
    if (stat.isSymbolicLink()) throw new Error(`Symlink cannot be captured: ${file}`)
  }
  const stat = await lstat(current)
  if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error(`Unsupported or oversized file: ${file}`)
}

// Untracked files are captured as text only: symlinks still refuse, binary or oversized files are skipped.
async function isCapturableText(directory: string, file: string) {
  try {
    await safeTextPath(directory, file)
  } catch (cause) {
    if (cause instanceof Error && cause.message.startsWith("Symlink")) throw cause
    return false
  }
  return true
}

function withoutBinarySections(patch: string) {
  const sections = patch.split(/(?=^diff --git )/m)
  const binary: string[] = []
  const kept = sections.filter((section) => {
    if (!/^diff --git /.test(section) || !/^Binary files |^GIT binary patch/m.test(section)) return true
    const name = /^diff --git a\/(.+) b\/\1$/m.exec(section)?.[1]
    if (name) binary.push(name)
    return false
  })
  return { patch: kept.join(""), binary }
}

/** Directories never walked when a snapshot runs outside Git (inside Git, `.gitignore` decides). */
const SNAPSHOT_SKIP_DIRS = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".turbo",
  "coverage",
  ".cache",
  "__pycache__",
  ".venv",
  ".code-beaver",
])

async function walk(directory: string, relative: string, files: string[], skipped: string[]) {
  for (const entry of await readdir(path.join(directory, relative), { withFileTypes: true })) {
    const child = relative ? `${relative}/${entry.name}` : entry.name
    if (entry.isSymbolicLink()) skipped.push(child)
    else if (entry.isDirectory()) {
      if (!SNAPSHOT_SKIP_DIRS.has(entry.name)) await walk(directory, child, files, skipped)
    } else if (entry.isFile()) files.push(child)
  }
}

export function createReviewSourceAdapter(run: RunGit = runGit, now: () => number = Date.now): SourceCapture {
  // Content, not timestamps: same-size edits with preserved mtimes must invalidate
  // Explain requests too. Stream regular files without following a swapped symlink.
  async function fileIdentity(directory: string, file: string) {
    const target = path.join(directory, file)
    const stat = await lstat(target)
    if (!stat.isFile()) return [file, stat.size, stat.mtimeMs, "non-regular"]
    const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const digest = createHash("sha256")
      for await (const chunk of handle.createReadStream({ autoClose: false })) digest.update(chunk)
      return [file, digest.digest("hex")]
    } finally {
      await handle.close()
    }
  }
  async function git(directory: string, args: string[]) {
    const result = await run(directory, args)
    if (result.code !== 0) throw new Error(`Git could not resolve review scope (${args[0]})`)
    return result.stdout
  }

  async function revision(directory: string, ref: string) {
    if (!ref.trim() || ref.startsWith("-") || /[\0\r\n]/.test(ref))
      throw new Error("A revision, never a Git option, is required")
    return (await git(directory, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`])).trim()
  }

  async function defaultBase(directory: string) {
    const refs = (await git(directory, ["for-each-ref", "--format=%(symref)", "refs/remotes"]))
      .split("\n")
      .map((ref) => ref.trim())
      .filter(Boolean)
    const unique = [...new Set(refs)]
    if (unique.length !== 1)
      throw new Error("Default base is unresolved or ambiguous. Set a base in Code Beaver Settings.")
    return unique[0]
  }

  /**
   * A "no diff" review of the code exactly as it is now. Nothing is captured but the identity of the
   * current state (provenance); the reviewer chooses which files to inspect. No baseline, no Git needed.
   */
  async function captureSnapshot(input: SourceCaptureInput): Promise<CapturedReviewSource> {
    const directory = await realpath(input.directory)
    let headRef = "snapshot"
    const state: unknown[] = []
    let inGit = false
    try {
      inGit = (await run(directory, ["rev-parse", "--is-inside-work-tree"])).code === 0
    } catch {
      inGit = false // Git missing or unusable: a snapshot never depends on it.
    }
    if (inGit) {
      const head = await run(directory, ["rev-parse", "--verify", "HEAD^{commit}"])
      if (head.code === 0 && head.stdout.trim()) {
        headRef = head.stdout.trim()
        state.push(
          await git(directory, [
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--no-renames",
            "HEAD",
            "--",
            OWN_DIRECTORY,
          ]),
        )
      }
      const untracked = (
        await git(directory, ["ls-files", "--others", "--exclude-standard", "-z", "--", OWN_DIRECTORY])
      )
        .split("\0")
        .filter(Boolean)
      for (const file of untracked.sort()) {
        state.push(await fileIdentity(directory, file))
      }
    } else {
      const files: string[] = []
      await walk(directory, "", files, [])
      for (const file of files.sort()) {
        state.push(await fileIdentity(directory, file))
      }
    }
    const scope = { mode: "snapshot" as const, base: "none" }
    return {
      scope,
      headRef,
      sourceFingerprint: createHash("sha256").update(JSON.stringify({ scope, headRef, state })).digest("hex"),
      capturedPatch: "",
      changedFiles: [],
      capturedAt: now(),
    }
  }

  async function capture(input: SourceCaptureInput): Promise<CapturedReviewSource> {
    if (input.scope === "snapshot") return captureSnapshot(input)
    const directory = await realpath(input.directory)
    const root = await realpath((await git(directory, ["rev-parse", "--show-toplevel"])).trim())
    if (directory !== root) throw new Error("Review location must be the checkout root")
    for (const file of input.paths ?? []) validateRelativeFile(file)
    const headRef = await revision(directory, "HEAD")
    let baseRef = "HEAD"
    let from = headRef
    let to: string | undefined
    let singleCommit: string | undefined
    if (input.scope === "range") {
      const match = /^(.+?)(\.\.\.?)(.+)$/.exec(input.range ?? "")
      if (match) {
        const left = await revision(directory, match[1])
        to = await revision(directory, match[3])
        from = match[2] === "..." ? (await git(directory, ["merge-base", left, to])).trim() : left
      } else {
        const commit = await revision(directory, input.range ?? "")
        from = commit
        to = commit
        singleCommit = commit
      }
      baseRef = input.range!
    } else if (input.scope !== "uncommitted") {
      baseRef = input.base?.trim() || (await defaultBase(directory))
      const base = await revision(directory, baseRef)
      from = (await git(directory, ["merge-base", base, headRef])).trim()
      if (input.scope === "committed-vs-base") to = headRef
    }
    const paths = ["--", ...(input.paths ?? []).map((file) => `:(literal)${file}`), OWN_DIRECTORY]
    const options = ["--no-ext-diff", "--no-textconv", "--no-color", "--no-renames"]
    const diff = singleCommit
      ? ["show", "--format=", "--root", ...options, singleCommit]
      : ["diff", ...options, from, ...(to ? [to] : [])]

    async function collect() {
      let patch = await git(directory, [...diff, ...paths])
      let patchBytes = Buffer.byteLength(patch)
      if (patchBytes > MAX_GIT_OUTPUT_BYTES)
        throw new Error("Review patch exceeds the 64 MiB limit. Narrow the review scope or select fewer files.")
      let names = (await git(directory, [...diff, "--name-only", "-z", ...paths])).split("\0").filter(Boolean)
      const skipped: string[] = []
      if (!to) {
        const untracked = (await git(directory, ["ls-files", "--others", "--exclude-standard", "-z", ...paths]))
          .split("\0")
          .filter(Boolean)
        for (const file of untracked) {
          if (!(await isCapturableText(directory, file))) {
            skipped.push(file)
            continue
          }
          const result = await run(directory, ["diff", ...options, "--no-index", "--", "/dev/null", file])
          if (result.code !== 0 && result.code !== 1) throw new Error(`Could not capture untracked file: ${file}`)
          patchBytes += Buffer.byteLength(result.stdout)
          if (patchBytes > MAX_GIT_OUTPUT_BYTES)
            throw new Error("Review patch exceeds the 64 MiB limit. Narrow the review scope or select fewer files.")
          patch += result.stdout
          names.push(file)
        }
      }
      for (const file of names) validateRelativeFile(file)
      // Binary files cannot be reviewed as text: drop their sections and report them as skipped.
      const text = withoutBinarySections(patch)
      patch = text.patch
      skipped.push(...text.binary)
      names = names.filter((file) => !text.binary.includes(file))
      const capturedNames = [...patch.matchAll(/^diff --git a\/(.+) b\/\1$/gm)].map((match) => match[1])
      const uniqueNames = [...new Set(names)].sort()
      if (
        capturedNames.length !== (patch.match(/^diff --git /gm)?.length ?? 0) ||
        JSON.stringify([...new Set(capturedNames)].sort()) !== JSON.stringify(uniqueNames)
      ) {
        throw new Error("Captured patch/file inventory changed during capture or contains unsupported quoted paths")
      }
      return { patch, names: uniqueNames, skipped: [...new Set(skipped)].sort() }
    }

    const first = await collect()
    const second = await collect()
    if (
      first.patch !== second.patch ||
      JSON.stringify(first.names) !== JSON.stringify(second.names) ||
      headRef !== (await revision(directory, "HEAD"))
    ) {
      throw new Error("Checkout changed during capture. Request a fresh review.")
    }
    const scope = {
      mode: input.scope,
      base: baseRef,
      ...(input.range ? { range: input.range } : {}),
      ...(input.paths ? { paths: input.paths } : {}),
    }
    const sourceFingerprint = createHash("sha256")
      .update(JSON.stringify({ scope, from, to, headRef, ...first }))
      .digest("hex")
    return {
      scope,
      baseRef,
      headRef,
      sourceFingerprint,
      capturedPatch: first.patch,
      changedFiles: first.names,
      ...(first.skipped.length ? { skippedFiles: first.skipped } : {}),
      capturedAt: now(),
    }
  }

  return { capture, defaultBase }
}
