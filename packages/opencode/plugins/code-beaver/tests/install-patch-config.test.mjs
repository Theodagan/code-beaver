import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { parse } from "jsonc-parser"
import {
  patchCliConfigFile,
  patchCliConfigText,
  patchConfigText,
} from "../../../scripts/install-patch-config.mjs"

const pkgPath = "/home/me/.code-beaver/opencode"
const instr = `${pkgPath}/instructions/code-beaver-resolution.md`
const npmSpec = "@theodagan/code-beaver-opencode@latest"
const read = (text) => parse(text, [], { allowTrailingComma: true })

test("cli.json: creates the plugins list with the install path", () => {
  const { text, changed } = patchCliConfigText("", { pkgPath })
  assert.equal(changed, true)
  assert.deepEqual(read(text), { $schema: "https://opencode.ai/v2/cli.json", plugins: [pkgPath] })
})

test("cli.json: repoints a legacy string entry in place, keeping order, comments and other plugins", () => {
  const input = `{
  // my terminal plugins
  "plugins": [
    "./plugins/brief-me",
    "./plugins/code-beaver",
    "./plugins/retry-later",
  ],
  "session": { "sidebar": "auto" }
}
`
  const { text } = patchCliConfigText(input, { pkgPath })
  assert.match(text, /\/\/ my terminal plugins/)
  assert.deepEqual(read(text).plugins, ["./plugins/brief-me", pkgPath, "./plugins/retry-later"])
  assert.deepEqual(read(text).session, { sidebar: "auto" })
})

test("cli.json: keeps the options of an object entry and is idempotent", () => {
  const input = JSON.stringify({ plugins: [{ package: "@theodagan/code-beaver-opencode", options: { x: 1 } }] })
  const once = patchCliConfigText(input, { pkgPath })
  assert.deepEqual(read(once.text).plugins, [{ package: pkgPath, options: { x: 1 } }])
  const twice = patchCliConfigText(once.text, { pkgPath })
  assert.equal(twice.changed, false)
})

test("cli.json: appends when Code Beaver is absent, and refuses unparseable input", () => {
  assert.deepEqual(read(patchCliConfigText('{ "plugins": ["./a"] }', { pkgPath }).text).plugins, ["./a", pkgPath])
  assert.throws(() => patchCliConfigText('{ "plugins": [', { pkgPath }), /parse error/)
})

test("cli.json file: creates a missing file and backs up an existing one before changing it", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "cb-cli-"))
  const fresh = path.join(dir, "fresh.json")
  assert.equal(patchCliConfigFile(fresh, { pkgPath }).status, "created")
  assert.deepEqual(read(readFileSync(fresh, "utf8")).plugins, [pkgPath])
  assert.equal(patchCliConfigFile(fresh, { pkgPath }).status, "up-to-date")

  const existing = path.join(dir, "cli.json")
  writeFileSync(existing, '{ "plugins": ["./plugins/code-beaver"] }\n')
  assert.equal(patchCliConfigFile(existing, { pkgPath }).status, "updated")
  assert.equal(readFileSync(`${existing}.code-beaver-backup`, "utf8"), '{ "plugins": ["./plugins/code-beaver"] }\n')
  assert.ok(existsSync(existing))
})

test("opencode.json: repoints an existing entry and keeps its options", () => {
  const input = JSON.stringify({ plugins: [{ package: "./plugins/code-beaver", options: { toolGrantExclude: ["x"] } }] })
  const result = patchConfigText(input, { pkgPath })
  const data = read(result.text)
  assert.deepEqual(data.plugins, [{ package: pkgPath, options: { toolGrantExclude: ["x"] } }])
  assert.equal(data.instructions, undefined)
  assert.equal(result.standalone, false)
})

test("opencode.json: new and string entries use the shared daemon default; an explicit storage choice is kept and reported", () => {
  assert.deepEqual(read(patchConfigText("{}", { pkgPath }).text).plugins, [pkgPath])
  assert.deepEqual(read(patchConfigText(JSON.stringify({ plugins: ["./x"] }), { pkgPath }).text).plugins, ["./x", pkgPath])
  const legacyString = read(patchConfigText(JSON.stringify({ plugins: ["./plugins/code-beaver"] }), { pkgPath }).text)
  assert.deepEqual(legacyString.plugins, [pkgPath])
  const standalone = patchConfigText(JSON.stringify({ plugins: [{ package: pkgPath, options: { daemon: false } }] }), { pkgPath })
  assert.deepEqual(read(standalone.text).plugins, [{ package: pkgPath, options: { daemon: false } }])
  assert.equal(standalone.standalone, true)
  const shared = read(patchConfigText(JSON.stringify({ plugins: [{ package: pkgPath, options: { daemon: true } }] }), { pkgPath }).text)
  assert.deepEqual(shared.plugins, [{ package: pkgPath, options: { daemon: true } }])
})

test("re-running against an install folder without 'code-beaver' in its path updates in place", () => {
  const custom = "/opt/tools/cb/opencode"
  const once = patchConfigText(JSON.stringify({ plugins: [{ package: custom, options: { a: 1, daemon: false } }] }), { pkgPath: custom })
  assert.deepEqual(read(once.text).plugins, [{ package: custom, options: { a: 1, daemon: false } }])
  const cli = patchCliConfigText(JSON.stringify({ plugins: [custom] }), { pkgPath: custom })
  assert.equal(cli.changed, false)
})

test("opencode.json: removes the resolution instruction earlier installers added, keeping the rest and comments", () => {
  const input = `{
  // mine
  "instructions": ["~/notes/a.md", "${instr}", "./b.md"],
  "plugins": ["${pkgPath}"]
}
`
  const result = patchConfigText(input, { pkgPath })
  assert.equal(result.changed, true)
  assert.match(result.text, /\/\/ mine/)
  assert.deepEqual(read(result.text).instructions, ["~/notes/a.md", "./b.md"])
  assert.equal(patchConfigText(result.text, { pkgPath }).changed, false)
})

test("switching to the npm package repoints the release entry in both files, whatever its folder", () => {
  const custom = "/opt/tools/cb/opencode"
  const config = JSON.stringify({ plugins: ["./x", { package: custom, options: { findingRetentionDays: 30 } }] })
  const once = patchConfigText(config, { pkgPath: npmSpec, previous: custom })
  assert.deepEqual(read(once.text).plugins, ["./x", { package: npmSpec, options: { findingRetentionDays: 30 } }])
  assert.equal(patchConfigText(once.text, { pkgPath: npmSpec, previous: custom }).changed, false)
  const cli = patchCliConfigText(JSON.stringify({ plugins: ["./tui", custom] }), { pkgPath: npmSpec, previous: custom })
  assert.deepEqual(read(cli.text).plugins, ["./tui", npmSpec])
})
