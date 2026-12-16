import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, readdirSync, existsSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "yaml"

const root = fileURLToPath(new URL("../../../", import.meta.url))
const skillRoot = path.join(root, "skills")
const names = readdirSync(skillRoot).filter((name) => existsSync(path.join(skillRoot, name, "SKILL.md")))
const frontmatter = (text) => parse(/^---\n([\s\S]+?)\n---/.exec(text)[1])
const wildcard = (value) =>
  new RegExp(
    `^${value
      .split("*")
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*")}$`,
  )

test("every named skill capability has a bundled implementation", () => {
  for (const file of readdirSync(path.join(root, "agents")).filter((file) => file.endsWith(".md"))) {
    const config = frontmatter(readFileSync(path.join(root, "agents", file), "utf8"))
    for (const rule of config.permissions ?? []) {
      if (rule.action !== "skill" || rule.effect !== "allow" || rule.resource === "*") continue
      assert.ok(
        names.some((name) => wildcard(rule.resource).test(name)),
        `${file}: missing skill ${rule.resource}`,
      )
    }
  }
})

test("skill entry points include their local reference and helper files", () => {
  for (const name of names) {
    const directory = path.join(skillRoot, name)
    const text = readFileSync(path.join(directory, "SKILL.md"), "utf8")
    assert.equal(frontmatter(text).name, name)
    for (const match of text.matchAll(
      /(?:\]\(|`)((?:references|scripts|prompts|assets)\/[\w./-]+\.(?:md|mjs|py|html|json))/g,
    )) {
      assert.ok(existsSync(path.join(directory, match[1])), `${name}: missing ${match[1]}`)
    }
  }
})

test("personal standalone explainers and their renderers are not bundled", () => {
  assert.ok(!names.includes("explain"))
  assert.ok(!names.includes("visual-explainer"))
  assert.ok(names.includes("code-beaver-explain"))
})
