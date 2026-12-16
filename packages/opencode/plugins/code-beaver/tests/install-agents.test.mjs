import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, mkdir, readFile, readdir, readlink, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { agentsDirectory, installAgents } from "../../../scripts/install-agents.mjs"

test("native installer is idempotent and never changes personal config or agents", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "code-beaver-agents-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const target = path.join(root, "agents")
  await mkdir(target)
  await writeFile(path.join(target, "legacy-Sherlock.md"), "private agent")
  await writeFile(path.join(root, "opencode.json"), '{"agents":{"Sherlock":{"model":"private/model"}}}')
  const config = await readFile(path.join(root, "opencode.json"), "utf8")
  const preview = await installAgents(target, { dryRun: true })
  assert.equal(preview.length, 3)
  assert.deepEqual(await readdir(target), ["legacy-Sherlock.md"])
  await installAgents(target)
  assert.equal(
    await readlink(path.join(target, "Sherlock.md")),
    path.join(agentsDirectory, "Sherlock.md"),
  )
  assert.ok((await installAgents(target)).every((entry) => entry.status === "installed"))
  assert.equal(await readFile(path.join(target, "legacy-Sherlock.md"), "utf8"), "private agent")
  assert.equal(await readFile(path.join(root, "opencode.json"), "utf8"), config)
})

test("a conflicting definition blocks installation before any links are created", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "code-beaver-agents-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(path.join(root, "Sherlock.md"), "existing customization")
  await assert.rejects(installAgents(root), /Refusing to replace/)
  assert.deepEqual(await readdir(root), ["Sherlock.md"])
  assert.equal(await readFile(path.join(root, "Sherlock.md"), "utf8"), "existing customization")
})
