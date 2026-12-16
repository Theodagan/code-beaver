import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createReviewSourceAdapter } from "../src/modules/reviews/adapters/driven/review-source.adapter"
import { runGit } from "../src/adapters/driven/git/git"

async function dir(work: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "code-beaver-snapshot-"))
  try {
    await mkdir(path.join(directory, "src"))
    await writeFile(path.join(directory, "src", "plan.ts"), "const a = 1\n")
    await work(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function commitAll(directory: string) {
  for (const args of [
    ["init", "--initial-branch=master"],
    ["config", "user.name", "Fixture"],
    ["config", "user.email", "fixture@example.invalid"],
    ["add", "."],
    ["commit", "-m", "base"],
  ])
    if ((await runGit(directory, args)).code !== 0) throw new Error(`Fixture Git failure: ${args[0]}`)
}

describe("no-diff snapshot capture", () => {
  test("generated explainers never enter captured patches or invalidate source identity", async () => {
    for (const useGit of [false, true]) await dir(async (directory) => {
      await mkdir(path.join(directory,".code-beaver/explainers"),{recursive:true})
      await writeFile(path.join(directory,".code-beaver/explainers/CB-0001.html"),"original artifact")
      if (useGit) await commitAll(directory)
      const source=createReviewSourceAdapter()
      const before=await source.capture({directory,scope:"snapshot"})
      await writeFile(path.join(directory,".code-beaver/explainers/CB-0001.html"),"updated artifact")
      await writeFile(path.join(directory,".code-beaver/explainers/CB-0002.html"),"new artifact")
      expect((await source.capture({directory,scope:"snapshot"})).sourceFingerprint).toBe(before.sourceFingerprint)
      if (useGit) {
        expect((await source.capture({directory,scope:"uncommitted"})).changedFiles).toEqual([])
        expect((await source.capture({directory,scope:"uncommitted",paths:[".code-beaver"]})).changedFiles).toEqual([])
        await writeFile(path.join(directory,"src/plan.ts"),"const a = 2\n")
        const captured=await source.capture({directory,scope:"uncommitted"})
        expect(captured.changedFiles).toEqual(["src/plan.ts"])
        expect(captured.capturedPatch).not.toContain(".code-beaver")
      }
    })
  })
  test("captures only the identity of the current code: no patch, no files, no baseline, no paths needed", async () => {
    await dir(async (directory) => {
      const source = await createReviewSourceAdapter().capture({ directory, scope: "snapshot" })
      expect(source.scope).toEqual({ mode: "snapshot", base: "none" })
      expect(source.capturedPatch).toBe("")
      expect(source.changedFiles).toEqual([])
      expect(source.baseRef).toBeUndefined()
      expect(source.headRef).toBe("snapshot")
      expect(source.sourceFingerprint).toHaveLength(64)
    })
  })

  test("works on a branch identical to its base, where every diff scope is empty", async () => {
    await dir(async (directory) => {
      await commitAll(directory)
      const adapter = createReviewSourceAdapter()
      expect((await adapter.capture({ directory, scope: "uncommitted" })).changedFiles).toEqual([])
      const source = await adapter.capture({ directory, scope: "snapshot" })
      expect(source.headRef).toMatch(/^[0-9a-f]{40}$/)
    })
  })

  test("fingerprint is stable for identical code and changes when the code changes (git and non-git)", async () => {
    for (const useGit of [false, true])
      await dir(async (directory) => {
        if (useGit) await commitAll(directory)
        const adapter = createReviewSourceAdapter()
        const a = await adapter.capture({ directory, scope: "snapshot" })
        expect((await adapter.capture({ directory, scope: "snapshot" })).sourceFingerprint).toBe(a.sourceFingerprint)
        await writeFile(path.join(directory, "src", "plan.ts"), "const a = 22222\n")
        expect((await adapter.capture({ directory, scope: "snapshot" })).sourceFingerprint).not.toBe(a.sourceFingerprint)
        await writeFile(path.join(directory, "src", "new.ts"), "x\n")
        const c = await adapter.capture({ directory, scope: "snapshot" })
        expect(c.sourceFingerprint).not.toBe(a.sourceFingerprint)
      })
  })
})
