// Opt-in installed-host regression harness (plan 8c71d4 T12).
// Run: CB_HOST_HARNESS=1 node --test tests/resolution-check-host.test.mjs
// Without CB_HOST_HARNESS the suite reports why it skipped instead of claiming
// installed compatibility. It never restarts the shared service, never resolves
// real findings, and never opens a viewer.
import { test } from "node:test"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const enabled = process.env.CB_HOST_HARNESS === "1"
const skip = enabled ? undefined : "set CB_HOST_HARNESS=1 to run the installed-host checks"
const pluginDir = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "..")
const repoRoot = path.resolve(pluginDir, "../..")
const run = (command, args, options) =>
  new Promise((resolve) => {
    execFile(command, args, { encoding: "utf8", timeout: 60_000, ...options }, (error, stdout, stderr) =>
      resolve({ ok: !error, stdout, stderr: String(stderr ?? ""), error }),
    )
  })

test("harness is deliberately opt-in and reports its prerequisite", { skip }, async () => {
  assert.equal(enabled, true)
})

test("installed OpenCode version is recorded", { skip }, async () => {
  const version = await run("opencode", ["--version"])
  assert.ok(version.ok, `opencode --version failed: ${version.stderr}`)
  console.log("installed", version.stdout.trim())
})

test("the installed native guide exporter accepts generated guides", { skip }, async () => {
  const { validateGuide, exportGuide } = await import("../guides.mjs")
  const diff = "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new\n"
  const directory = await mkdtemp(path.join(os.tmpdir(), "cb-host-"))
  const fixture = {
    guide: {
      title: "Harness finding",
      intent: "Installed-host export check for plan 8c71d4 T12.",
      sections: [{ title: "Single placement", overview: "Overview text", diffs: [{ file: "a.txt", summary: "harness finding" }] }],
    },
    evidence: { patch: diff, names: ["a.txt"], fingerprint: "harness" },
  }
  validateGuide(fixture.guide, fixture.evidence)
  const exported = await exportGuide({ directory, requestID: `review_${"b".repeat(32)}`, ...fixture })
  const html = await import("node:fs/promises").then((fs) => fs.readFile(exported.path, "utf8"))
  assert.match(html, /plannotator-guided-review/)
})

test("the exporter rejects the structurally invalid guide (missing summary)", { skip }, async () => {
  const { validateGuide } = await import("../guides.mjs")
  const evidence = { patch: "x", names: ["a.txt"], fingerprint: "harness" }
  assert.throws(
    () => validateGuide({ title: "t", intent: "i", sections: [{ title: "s", overview: "o", diffs: [{ file: "a.txt" }] }] }, evidence),
    /requires a summary/,
  )
})

test("the plugin configuration and guidance wire-up is present on disk", { skip }, async () => {
  // Cheap checks: they document what the installed host must read, without
  // claiming runtime behavior from disk alone.
  const config = JSON.parse(readFileSync(path.join(repoRoot, "opencode.json"), "utf8"))
  assert.ok(config.instructions.some((entry) => String(entry).includes("code-beaver-resolution.md")))
})
