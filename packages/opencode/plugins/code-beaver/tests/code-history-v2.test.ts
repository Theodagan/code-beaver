import { expect, test } from "bun:test"
import { mkdtemp, writeFile, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createGitCodeHistory } from "../src/modules/findings/adapters/driven/git-code-history.adapter"
import { createCodeHistoryService } from "../src/modules/findings/application/code-history-service"
import { runGit } from "../src/adapters/driven/git/git"
import { surfaceFixture } from "./surface-fixtures-v2"

test("bounded range history is honest about local edits, missing/renamed paths and unsafe input", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "beaver-history-"))
  try {
    for (const args of [["init"], ["config", "user.name", "Alex"], ["config", "user.email", "fixture@example.invalid"]])
      await runGit(directory, args)
    await writeFile(path.join(directory, "file.ts"), "one\ntwo\n")
    await runGit(directory, ["add", "."])
    await runGit(directory, ["commit", "-m", "Initial behavior"])
    const head = (await runGit(directory, ["rev-parse", "HEAD"])).stdout.trim()
    const history = createGitCodeHistory()
    const result = await history.read(directory, "file.ts", "1-2", head)
    expect(result.status).toBe("available")
    expect(result.commits[0]).toMatchObject({ author: "Alex", message: "Initial behavior", hash: head })
    expect(result.note).toContain("not proven defect introduction")
    const shallow = path.join(directory, "shallow")
    expect((await runGit(directory, ["clone", "--depth", "1", `file://${directory}`, shallow])).code).toBe(0)
    expect((await history.read(shallow, "file.ts", 1, head)).note).toContain("Shallow clone")
    const controller = new AbortController()
    controller.abort()
    await expect(history.read(directory, "file.ts", 1, head, controller.signal)).rejects.toThrow()
    await writeFile(path.join(directory, "file.ts"), "changed\ntwo\n")
    expect((await history.read(directory, "file.ts", 1, head)).status).toBe("uncommitted")
    expect((await history.read(directory, "missing.ts", 1, head)).status).toBe("unavailable")
    expect((await history.read(directory, "file.ts", "N/A", head)).status).toBe("unavailable")
    expect((await history.read(directory, "file.ts", 1, "--all")).status).toBe("unavailable")
    await expect(history.read(directory, "../escape", 1, head)).rejects.toThrow("Unsafe")
    await runGit(directory, ["mv", "file.ts", "renamed.ts"])
    expect((await history.read(directory, "file.ts", 1, head)).status).not.toBe("available")
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("history retrieval is lazy and cached by evidence/location; no model work", async () => {
  const f = await surfaceFixture()
  let reads = 0
  const history = createCodeHistoryService({
    store: f.store,
    history: {
      read: async () => {
        reads++
        return { status: "unavailable", note: "No committed range", commits: [] }
      },
    },
  })
  expect(reads).toBe(0)
  await Promise.all([history.get(f.checkout, "CB-0001"), history.get(f.checkout, "CB-0001")])
  expect(reads).toBe(1)
  await f.store.mutate(f.checkout, undefined, (state) => {
    state.findings[0].line = 2
    state.findings[0].version++
  })
  await history.get(f.checkout, "CB-0001")
  expect(reads).toBe(2)
  expect(f.sessions.prompts).toEqual([])
})
