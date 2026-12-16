// Guidance wiring for the Build resolution obligation (plan 8c71d4 T7).
// Run: bun test tests/build-resolution-guidance-v2.test.ts
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"

const pluginDir = path.resolve(import.meta.dir, "..")
const repoRoot = path.resolve(pluginDir, "../..")

describe("build resolution guidance", () => {
  // The example configuration the install guide tells people to copy.
  const config = JSON.parse(readFileSync(path.join(repoRoot, "opencode.example.json"), "utf8"))
  const dbContext = readFileSync(path.join(repoRoot, "instructions/code-beaver-resolution.md"), "utf8")

  test("the bundled instruction file is wired into the example host configuration", () => {
    expect(config.instructions.some((entry: string) => entry.endsWith("/instructions/code-beaver-resolution.md"))).toBe(true)
    expect(config.plugins.some((entry: { package: string }) => entry.package.endsWith("/plugins/code-beaver"))).toBe(true)
  })

  test("the guidance carries the scoped completion obligation without replacing agent prompts", () => {
    expect(dbContext).toContain("code_beaver_resolve")
    expect(dbContext).toContain("code_beaver_findings_get")
    expect(dbContext).toContain("Worker completion")
    expect(dbContext).toContain("not a general verification or review obligation")
    expect(dbContext).toContain("disclose")
  })
})
