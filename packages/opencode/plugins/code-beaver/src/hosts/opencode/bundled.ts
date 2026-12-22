// What this package ships besides code: the Code Beaver skills (registered here) and the
// resolution instruction and native agent fleet. Native discovery files let OpenCode own
// configuration merging. A skill the person already has under the same id wins.
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { parse as parseYaml } from "yaml"

/** packages/opencode, whatever the plugin's install location. */
export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..")

/** This package's release version: the daemon and agent definitions it ships belong to it. */
export const PACKAGE_VERSION: string = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, "package.json"), "utf8")).version

export interface BundledSkill {
  id: string
  name: string
  description?: string
  path: string
  content: string
}

/** Parse native YAML frontmatter, including folded descriptions and quoted values. */
export function parseSkill(file: string, text: string): BundledSkill {
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text)
  const fields = match ? parseYaml(match[1]!) : {}
  const name = typeof fields?.name === "string" ? fields.name : path.basename(path.dirname(file))
  return {
    id: name,
    name,
    ...(typeof fields?.description === "string" ? { description: fields.description.trim() } : {}),
    path: file,
    content: (match?.[2] ?? text).trim(),
  }
}

export function bundledSkills(root = path.join(PACKAGE_ROOT, "skills")): BundledSkill[] {
  let entries: string[] = []
  try {
    entries = readdirSync(root)
  } catch {
    return []
  }
  return entries
    .sort()
    .map((name) => path.join(root, name, "SKILL.md"))
    .flatMap((file) => {
      try {
        return [parseSkill(file, readFileSync(file, "utf8"))]
      } catch {
        return []
      }
    })
}

type SkillEditor = {
  get(id: string): unknown
  add(skill: never): void
}

/** Adds every bundled skill the host does not already have; returns the ids added. */
export function addBundledSkills(editor: SkillEditor, skills = bundledSkills()): string[] {
  const added: string[] = []
  for (const skill of skills) {
    if (editor.get(skill.id)) continue
    editor.add(skill as never)
    added.push(skill.id)
  }
  return added
}
