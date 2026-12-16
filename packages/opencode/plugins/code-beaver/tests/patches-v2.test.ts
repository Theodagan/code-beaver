import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  applyHunksExactly,
  parseExactPatch,
  previewExactPatch,
  gitApply,
} from "../src/modules/patches/adapters/driven/exact-patch.adapter"
import { runGit } from "../src/adapters/driven/git/git"
import { wirePatchService as createPatchService } from "../src/main/services"
import { diff, MemoryStorage, seed } from "./helpers-v2"

async function fixture(work: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "code-beaver-patch-"))
  try {
    await runGit(directory, ["init"])
    await writeFile(path.join(directory, "file.txt"), "before\n")
    await runGit(directory, ["add", "file.txt"])
    await work(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

describe("exact whole-patch application", () => {
  test("rejects stale positions, binary, rename, symlink and metadata operations", () => {
    const patch = parseExactPatch(diff)[0]!
    expect(applyHunksExactly("before\n", patch)).toBe("after\n")
    expect(() => applyHunksExactly("other\nbefore\n", patch)).toThrow("Stale")
    expect(() => parseExactPatch(diff.replace("b/file.txt", "b/other.txt"))).toThrow()
    expect(() => parseExactPatch(diff.replace("--- a/file.txt", "--- /dev/null"))).toThrow()
    expect(() => parseExactPatch(diff.replace("file.txt", "../escape"))).toThrow()
    expect(() => parseExactPatch("GIT binary patch\n")).toThrow()
  })

  test("applies only after preview and preserves the index", async () => {
    await fixture(async (directory) => {
      const storage = new MemoryStorage()
      const seeded = await seed(storage, directory)
      const context = seeded.context
      const service = createPatchService(storage, () => 100)
      const beforeIndex = await runGit(directory, ["diff", "--cached", "--binary"])
      const preview = await service.preview(context, "CB-0001")
      await service.apply(context, {
        sessionID: "parent",
        actionID: "apply-1",
        findingId: "CB-0001",
        expectedVersion: preview.findingVersion,
        diffHash: preview.diffHash,
        files: preview.files,
        confirmed: true,
      })
      expect(await readFile(path.join(directory, "file.txt"), "utf8")).toBe("after\n")
      expect((await runGit(directory, ["diff", "--cached", "--binary"])).stdout).toBe(beforeIndex.stdout)
      expect((await seeded.store.get(context)).findings[0]?.history.at(-1)?.reason).toContain("User-accepted")
    })
  })

  test("stale preview and symlink escape leave source untouched", async () => {
    await fixture(async (directory) => {
      const storage = new MemoryStorage()
      const { context, store } = await seed(storage, directory)
      const service = createPatchService(storage, () => 100)
      const preview = await service.preview(context, "CB-0001")
      await writeFile(path.join(directory, "file.txt"), "unrelated user edit\n")
      await expect(
        service.apply(context, {
          sessionID: "parent",
          actionID: "stale",
          findingId: "CB-0001",
          expectedVersion: preview.findingVersion,
          diffHash: preview.diffHash,
          files: preview.files,
          confirmed: true,
        }),
      ).rejects.toThrow()
      expect((await store.get(context)).findings[0]?.state).toBe("open")
      expect(await readFile(path.join(directory, "file.txt"), "utf8")).toBe("unrelated user edit\n")
      await symlink("file.txt", path.join(directory, "link.txt"))
      await expect(previewExactPatch(directory, diff.replaceAll("file.txt", "link.txt"))).rejects.toThrow("Symlink")
    })
  })

  test("Git rejects a whole multi-file patch without partial writes", async () => {
    await fixture(async (directory) => {
      await writeFile(path.join(directory, "second.txt"), "unrelated\n")
      const invalid = `${diff}${diff.replaceAll("file.txt", "second.txt")}`
      await expect(gitApply(directory, invalid, false)).rejects.toThrow("failed")
      expect(await readFile(path.join(directory, "file.txt"), "utf8")).toBe("before\n")
    })
  })
})
