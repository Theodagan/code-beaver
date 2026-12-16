import { test } from "node:test"
import assert from "node:assert/strict"
import { readdir, readFile, stat } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { importsFrom, moduleGraphErrors, scanPlugin, violationsFor } from "../guard.mjs"
import { architecture as codeBeaver } from "../../../code-beaver/architecture.mjs"

const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url))

/** Plugins held to the module-first rules, each declaring its architecture as data. */
const STRICT = [codeBeaver]

/** Plugins not scanned yet. Each migrates onto the kernel later and then moves to STRICT. */
const GRANDFATHERED = {
  "orca-workers": "only its read-only progress API (api.mjs) is vendored here",
}

test("every plugin directory is either strict or explicitly grandfathered", async () => {
  const directories = (await readdir(path.join(repoRoot, "plugins"), { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && entry.name !== "shared")
    .map((entry) => entry.name)
    .sort()
  const strict = STRICT.map((config) => config.plugin)
  for (const name of directories)
    assert.ok(
      strict.includes(name) !== Object.hasOwn(GRANDFATHERED, name),
      `plugins/${name} must be listed exactly once: strict (architecture config) or GRANDFATHERED`,
    )
  for (const name of [...strict, ...Object.keys(GRANDFATHERED)])
    assert.ok(directories.includes(name), `${name} is listed but plugins/${name} does not exist`)
})

for (const config of STRICT) {
  test(`${config.plugin}: declared module graph is acyclic`, () => {
    assert.deepEqual(moduleGraphErrors(config.modules), [])
  })

  test(`${config.plugin}: every import respects the module-first hexagonal rules`, async () => {
    const { files, violations } = await scanPlugin(repoRoot, config)
    assert.ok(files > 0, `${config.plugin}: guard scanned no files`)
    assert.deepEqual(violations, [], violations.join("\n"))
  })
}

test("code-beaver: the module-first tree is in place and the ring-first tree is gone", async () => {
  const root = path.join(repoRoot, "plugins/code-beaver")
  const exists = (file) =>
    stat(path.join(root, file)).then(
      () => true,
      () => false,
    )
  for (const required of [
    "contract/code-beaver.mjs",
    "src/main/server.ts",
    "src/main/services.ts",
    "src/hosts/opencode/server.ts",
    "src/hosts/opencode/tui.tsx",
    "src/hosts/opencode/rpc-handlers.ts",
    "src/hosts/opencode/register-tools.ts",
    "src/modules/findings/ports/review-store.ts",
    "src/modules/reviews/ports/chat-session.ts",
    ...Object.keys(codeBeaver.modules).map((module) => `src/modules/${module}/api.ts`),
  ])
    assert.ok(await exists(required), `missing ${required}`)
  for (const retired of [
    "src/application",
    "src/infrastructure",
    "src/domain",
    "src/server.ts",
    "src/tui.tsx",
    // Reviews and dispatches run in the user's session: no child sessions, no child policy.
    "src/hosts/opencode/child-policy.ts",
  ])
    assert.ok(!(await exists(retired)), `${retired} must not exist`)
})

test("kernel runtime files import no host SDK, Zod or Effect", async () => {
  const kernel = path.join(repoRoot, "plugins/shared/kernel")
  for (const name of await readdir(kernel)) {
    if (!/\.m?[jt]s$/.test(name)) continue
    for (const { specifier } of importsFrom(await readFile(path.join(kernel, name), "utf8"))) {
      assert.doesNotMatch(specifier, /^@(?:opencode|opentui)|^zod$|^effect(?:\/|$)/, `${name} imports ${specifier}`)
      if (specifier.startsWith(".")) assert.match(specifier, /^\.\/[^/]+$/, `${name} reaches outside the kernel`)
    }
  }
})

// Deliberate fixtures prove each rule still fires (and legal edges stay legal) for
// a synthetic plugin, independent of the current Code Beaver tree.
const demo = {
  plugin: "demo",
  modules: { base: [], feature: ["base"] },
  lib: { "lib/allowed-io.mjs": ["driven"] },
  root: { "pure.mjs": ["application"] },
}
const M = "plugins/demo/src/modules"

test("guard rejects each forbidden direction with an actionable message", () => {
  const forbidden = [
    [`${M}/base/domain/a.ts`, 'import "../application/x.ts"', "a domain file must not import its module's application"],
    [`${M}/base/domain/a.ts`, 'import "../ports/x.ts"', "must not import its module's ports"],
    [`${M}/base/ports/a.ts`, 'import "../application/x.ts"', "a ports file must not import its module's application"],
    [`${M}/base/application/a.ts`, 'import "../adapters/driven/x.adapter.ts"', "its module's driven layer"],
    [`${M}/base/application/a.ts`, 'import "../adapters/driving/x.ts"', "its module's driving layer"],
    [`${M}/base/adapters/driving/a.ts`, 'import "../driven/x.adapter.ts"', "a driving file must not import its module's driven"],
    [`${M}/base/adapters/driven/a.ts`, 'import "../driving/x.ts"', "a driven file must not import its module's driving"],
    [`${M}/base/adapters/driven/a.ts`, 'import "../../application/x.ts"', "its module's application layer"],
    [`${M}/base/application/a.ts`, 'import "../../feature/api.ts"', "module base has no declared dependency on feature"],
    [`${M}/feature/application/a.ts`, 'import "../../base/domain/x.ts"', "cross-module import must go through base/api"],
    [`${M}/feature/domain/a.ts`, 'import { x } from "../../base/api.ts"', "a domain file may import base/api for types only"],
    [`${M}/feature/adapters/driven/a.ts`, 'import { x } from "../../../base/api.ts"', "for types only"],
    [`${M}/base/application/a.ts`, 'import { Plugin } from "@opencode/plugin"', "host SDK import outside"],
    [`${M}/base/adapters/driven/a.ts`, 'import { x } from "@opentui/solid"', "host SDK import outside"],
    [`${M}/base/application/a.ts`, 'import "../../../main/server.ts"', "an application file must not import main"],
    [`${M}/base/application/a.ts`, 'import "../../../hosts/opencode/server.ts"', "must not import hosts"],
    [`${M}/base/application/a.ts`, 'import "../../../adapters/driven/git/git.ts"', "must not import shared-driven"],
    [`${M}/base/application/a.ts`, 'import "../../../../../other/src/x.mjs"', "cross-plugin import must target plugins/other/contract/"],
    [`${M}/base/application/a.ts`, 'import "../../../../../shared/orca-transport.mjs"', "outside plugins/shared/{kernel,ui,dispatch}"],
    [`${M}/base/adapters/driven/a.ts`, 'import "../../../../../../../lib/other-io.mjs"', "lib/other-io.mjs is not allowlisted"],
    [`${M}/base/application/a.ts`, 'import "../../../../../../lib/allowed-io.mjs"', "lib/allowed-io.mjs is not allowlisted for application"],
    [`${M}/base/adapters/driven/a.ts`, 'import "../../../../../pure.mjs"', "plugin-root pure.mjs is not allowlisted for driven"],
    [`${M}/ghost/application/a.ts`, "", "module ghost is not declared"],
    [`${M}/base/helpers/a.ts`, "", "unknown module layer"],
    ["plugins/demo/src/stray.ts", "", "unplaced source file"],
    ["plugins/demo/src/ui/panel.tsx", 'import "../modules/base/api.ts"', "the UI reaches the server only through contract/"],
    ["plugins/demo/src/ui/panel.tsx", 'import "../hosts/opencode/rpc.ts"', "the UI reaches the server only through contract/"],
    ["plugins/demo/src/hosts/opencode/server.ts", 'import "../../modules/base/application/x.ts"', "hosts reach modules through main or a module api"],
    ["plugins/demo/src/hosts/opencode/server.ts", 'import "../../modules/base/adapters/driven/x.adapter.ts"', "hosts reach modules through main"],
    ["plugins/demo/contract/demo.mjs", 'import "../src/modules/base/api.ts"', "contract must not import"],
    ["plugins/demo/src/adapters/driven/git/git.ts", 'import "../../../modules/base/ports/x.ts"', "shared-driven must not import"],
    [`${M}/base/adapters/driven/store.adapter.ts`, 'import "../../domain/x.ts"', "driven adapter implements no base port"],
  ]
  for (const [file, content, expected] of forbidden) {
    const messages = violationsFor(demo, file, content)
    assert.ok(
      messages.some((message) => message.includes(expected)),
      `${file} <- ${content}: expected '${expected}', got ${JSON.stringify(messages)}`,
    )
  }
})

test("guard accepts the legitimate edges", () => {
  const allowed = [
    [`${M}/base/application/a.ts`, 'import "../domain/x.ts"\nimport "../ports/x.ts"\nimport "./y.ts"\nimport "../api.ts"'],
    [`${M}/base/ports/a.ts`, 'import type { X } from "../domain/x.ts"'],
    [`${M}/base/api.ts`, 'export { a } from "./application/a.ts"\nexport type { P } from "./ports/p.ts"'],
    [`${M}/base/adapters/driving/a.ts`, 'import "../../application/a.ts"\nimport "./b.ts"'],
    [`${M}/base/adapters/driven/store.adapter.ts`, 'import type { Store } from "../../ports/store.ts"\nimport "../../../../adapters/driven/git/git.ts"'],
    [`${M}/base/adapters/driven/io.adapter.ts`, 'import "../../ports/io.ts"\nimport "../../../../../../../lib/allowed-io.mjs"'],
    [`${M}/feature/application/a.ts`, 'import { createBase, type Store } from "../../base/api.ts"'],
    [`${M}/feature/domain/a.ts`, 'import type { Value } from "../../base/api.ts"'],
    [`${M}/feature/adapters/driven/x.adapter.ts`, 'import type { Store } from "../../../base/api.ts"\nimport "../../ports/x.ts"'],
    [`${M}/base/application/a.ts`, 'import "../../../../pure.mjs"\nimport type { T } from "../../../contracts/types.ts"'],
    [`${M}/base/application/a.ts`, 'import { ok } from "../../../../../shared/kernel/envelope.mjs"'],
    [`${M}/base/application/a.ts`, 'import "../../../../../other/contract/other.mjs"'],
    [`${M}/base/application/a.ts`, 'import { createHash } from "node:crypto"'],
    ["plugins/demo/src/main/server.ts", 'import "../modules/base/adapters/driven/store.adapter.ts"\nimport { Plugin } from "@opencode/plugin"'],
    ["plugins/demo/src/hosts/opencode/server.ts", 'import "../../main/server.ts"\nimport { Plugin } from "@opencode/plugin"\nimport type { T } from "../../modules/base/api.ts"'],
    ["plugins/demo/src/hosts/opencode/tui.tsx", 'import "../../ui/panel.tsx"\nimport "../../../contract/demo.mjs"'],
    ["plugins/demo/src/ui/panel.tsx", 'import "../../contract/demo.mjs"\nimport "../../../shared/ui/index.mjs"\nimport type { T } from "../contracts/types.ts"\nimport "@opentui/solid"'],
    ["plugins/demo/contract/demo.mjs", 'import { defineContract } from "../../shared/kernel/contract.mjs"'],
  ]
  for (const [file, content] of allowed) assert.deepEqual(violationsFor(demo, file, content), [], `${file} <- ${content}`)
})

test("module graph check reports cycles and unknown dependencies", () => {
  assert.deepEqual(moduleGraphErrors({ a: [], b: ["a"] }), [])
  assert.ok(moduleGraphErrors({ a: ["b"], b: ["c"], c: ["a"] }).some((error) => error.includes("cycle: a -> b -> c -> a")))
  assert.ok(moduleGraphErrors({ a: ["ghost"] }).some((error) => error.includes("unknown module ghost")))
})

test("import parsing sees multi-line, type-only, re-export and dynamic imports", () => {
  const found = importsFrom(
    'import {\n  a,\n  type B,\n} from "./a.ts"\nimport type { C } from "./c.ts"\nexport * from "./d.ts"\nexport type { E } from "./e.ts"\nconst f = await import("./f.mjs")\nimport "./g.css"',
  )
  assert.deepEqual(found, [
    { specifier: "./a.ts", typeOnly: false },
    { specifier: "./c.ts", typeOnly: true },
    { specifier: "./d.ts", typeOnly: false },
    { specifier: "./e.ts", typeOnly: true },
    { specifier: "./g.css", typeOnly: false },
    { specifier: "./f.mjs", typeOnly: false },
  ])
})
