import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  checkoutContext,
  sessionCheckoutContext,
} from "../src/modules/findings/adapters/driven/checkout-resolver.adapter"
import { runGit } from "../src/adapters/driven/git/git"

describe("canonical checkout identity", () => {
  test("shares subdirectory/symlink contexts but isolates another worktree", async () => {
    const temporary = await mkdtemp(path.join(os.tmpdir(), "code-beaver-identity-"))
    const directory = path.join(temporary, "repo")
    try {
      await mkdir(path.join(directory, "src"), { recursive: true })
      for (const args of [
        ["init"],
        ["config", "user.name", "Fixture"],
        ["config", "user.email", "fixture@example.invalid"],
      ])
        await runGit(directory, args)
      await writeFile(path.join(directory, "file.txt"), "fixture\n")
      await runGit(directory, ["add", "file.txt"])
      await runGit(directory, ["commit", "-m", "base"])
      const other = path.join(temporary, "worktree")
      expect((await runGit(directory, ["worktree", "add", "--detach", other])).code).toBe(0)
      const alias = path.join(temporary, "alias")
      await symlink(directory, alias)
      const main = await checkoutContext(directory)
      expect((await checkoutContext(path.join(directory, "src"))).checkoutId).toBe(main.checkoutId)
      expect((await checkoutContext(alias)).checkoutId).toBe(main.checkoutId)
      expect((await checkoutContext(other)).checkoutId).not.toBe(main.checkoutId)
      await runGit(directory, ["checkout", "--detach"])
      expect((await checkoutContext(directory)).checkoutId).not.toBe((await checkoutContext(other)).checkoutId)
    } finally {
      await rm(temporary, { recursive: true, force: true })
    }
  })

  test("sessions share a branch store while different branches remain isolated", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "code-beaver-session-"))
    try {
      for (const args of [
        ["init", "-b", "main"],
        ["config", "user.name", "Fixture"],
        ["config", "user.email", "fixture@example.invalid"],
      ])
        expect((await runGit(directory, args)).code).toBe(0)
      await writeFile(path.join(directory, "file.txt"), "fixture\n")
      await runGit(directory, ["add", "file.txt"])
      await runGit(directory, ["commit", "-m", "base"])
      const a = await sessionCheckoutContext(directory, "ses_a")
      const b = await sessionCheckoutContext(directory, "ses_b")
      expect((await sessionCheckoutContext(directory, "ses_a")).checkoutId).toBe(a.checkoutId)
      expect(a.checkoutId).toBe(b.checkoutId)
      await runGit(directory, ["checkout", "-b", "feature/one"])
      const feature = await sessionCheckoutContext(directory, "ses_c")
      expect(feature.checkoutId).not.toBe(a.checkoutId)
      expect(a.canonicalDirectory).toBe(b.canonicalDirectory)
      expect(feature.canonicalDirectory).toBe(a.canonicalDirectory)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
