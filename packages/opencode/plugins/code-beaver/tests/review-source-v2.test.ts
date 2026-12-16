import { describe, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createReviewSourceAdapter } from "../src/modules/reviews/adapters/driven/review-source.adapter"
import { runGit, validateRelativeFile } from "../src/adapters/driven/git/git"

async function fixture(work: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "code-beaver-source-"))
  async function git(...args: string[]) {
    const result = await runGit(directory, args)
    if (result.code !== 0) throw new Error(`Fixture Git failure: ${args[0]}`)
  }
  try {
    await git("init", "--initial-branch=base")
    await git("config", "user.name", "Fixture")
    await git("config", "user.email", "fixture@example.invalid")
    await writeFile(path.join(directory, "committed.txt"), "base\n")
    await writeFile(path.join(directory, "staged.txt"), "base\n")
    await writeFile(path.join(directory, "unstaged.txt"), "base\n")
    await git("add", ".")
    await git("commit", "-m", "base")
    await git("switch", "-c", "feature")
    await writeFile(path.join(directory, "committed.txt"), "committed change\n")
    await git("add", "committed.txt")
    await git("commit", "-m", "feature")
    await writeFile(path.join(directory, "staged.txt"), "staged change\n")
    await git("add", "staged.txt")
    await writeFile(path.join(directory, "unstaged.txt"), "unstaged change\n")
    await writeFile(path.join(directory, "untracked.txt"), "untracked change\n")
    await work(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

describe("exact review scope capture", () => {
  test("binary files are skipped, not fatal: tracked and untracked images stay out of the text patch", async () => {
    await fixture(async (directory) => {
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0, 1, 2, 3])
      await writeFile(path.join(directory, "shot.png"), png)
      await runGit(directory, ["add", "shot.png"])
      await writeFile(path.join(directory, "loose.png"), png)
      const source = await createReviewSourceAdapter().capture({ directory, scope: "all-vs-base", base: "base" })
      expect(source.skippedFiles).toEqual(["loose.png", "shot.png"])
      expect(source.changedFiles).toEqual(["committed.txt", "staged.txt", "unstaged.txt", "untracked.txt"])
      expect(source.capturedPatch).not.toMatch(/Binary files|GIT binary patch|shot\.png|loose\.png/)
    })
  })

  test("all vs base includes committed, staged, unstaged and untracked content", async () => {
    await fixture(async (directory) => {
      const source = await createReviewSourceAdapter().capture({ directory, scope: "all-vs-base", base: "base" })
      expect(source.changedFiles).toEqual(["committed.txt", "staged.txt", "unstaged.txt", "untracked.txt"])
      expect(source.capturedPatch).toContain("+untracked change")
      expect(source.sourceFingerprint).toHaveLength(64)
    })
  })

  test("captures tracked diffs larger than the former 32 MiB Git buffer", async () => {
    await fixture(async (directory) => {
      const content = "large review line\n".repeat(2_000_000)
      await writeFile(path.join(directory, "unstaged.txt"), content)
      const source = await createReviewSourceAdapter().capture({ directory, scope: "all-vs-base", base: "base" })
      expect(Buffer.byteLength(source.capturedPatch)).toBeGreaterThan(32 * 1024 * 1024)
      expect(source.capturedPatch).toContain("+large review line")
      expect(source.changedFiles).toContain("unstaged.txt")
    })
  }, 120_000)

  test("oversized Git output fails with a useful scope error", async () => {
    await fixture(async (directory) => {
      await writeFile(path.join(directory, "unstaged.txt"), "large review line\n".repeat(4_000_000))
      await expect(
        createReviewSourceAdapter().capture({ directory, scope: "all-vs-base", base: "base" }),
      ).rejects.toThrow("64 MiB limit. Narrow the review scope")
    })
  }, 120_000)

  test("uncommitted and committed scopes remain distinct", async () => {
    await fixture(async (directory) => {
      const adapter = createReviewSourceAdapter()
      const working = await adapter.capture({ directory, scope: "uncommitted" })
      const committed = await adapter.capture({ directory, scope: "committed-vs-base", base: "base" })
      expect(working.changedFiles).toEqual(["staged.txt", "unstaged.txt", "untracked.txt"])
      expect(committed.changedFiles).toEqual(["committed.txt"])
    })
  })

  test("file selection is literal and part of the snapshot", async () => {
    await fixture(async (directory) => {
      const source = await createReviewSourceAdapter().capture({
        directory,
        scope: "all-vs-base",
        base: "base",
        paths: ["unstaged.txt"],
      })
      expect(source.changedFiles).toEqual(["unstaged.txt"])
      expect("paths" in source.scope ? source.scope.paths : undefined).toEqual(["unstaged.txt"])
    })
  })

  test("explicit ranges exclude worktree content and unresolved default bases fail", async () => {
    await fixture(async (directory) => {
      const adapter = createReviewSourceAdapter()
      expect((await adapter.capture({ directory, scope: "range", range: "base..HEAD" })).changedFiles).toEqual([
        "committed.txt",
      ])
      await expect(adapter.capture({ directory, scope: "all-vs-base" })).rejects.toThrow("base")
    })
  })

  test("unsafe paths cannot become Git options, traversal, or metadata selection", () => {
    for (const file of [
      "../secret",
      "/etc/passwd",
      ".git/config",
      ".GIT/config",
      "a/../b",
      "--output=x",
      "a\\b",
      "tab\tname",
    ]) {
      expect(() => validateRelativeFile(file)).toThrow()
    }
  })
})
