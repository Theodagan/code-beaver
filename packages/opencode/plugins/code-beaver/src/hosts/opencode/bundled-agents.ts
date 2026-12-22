// The Sherlock, debug and hound agents, registered by the plugin from its own agents/*.md so they
// always match the installed plugin version (no files to link or keep in sync).
//
// OpenCode 2.5 composes an agent from native defaults, global JSON rules, `agents.<id>` JSON and
// Markdown frontmatter, in that order, then host defaults (`browser * deny`…). Plugin transforms
// re-run on every recompute; the edit re-registered by agent-permissions.ts runs after those
// sources and sees the composed agent. So the bundled rules are appended last, exactly where the
// Markdown source would put them: every definition starts with `* * deny`, so global and
// `agents.<id>` JSON rules stay shadowed as they always were, and native `agents.<id>` fields
// such as `model` still apply.
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { parse as parseYaml } from "yaml"
import { PACKAGE_ROOT } from "./bundled.ts"

export type Rule = { action: string; resource: string; effect: "allow" | "deny" | "ask" }

export interface BundledAgent {
  id: string
  name: string
  system: string
  permissions: Rule[]
  /** Frontmatter fields copied onto the agent (description, mode, steps, color…). */
  fields: Record<string, unknown>
}

type Agent = { id: unknown; permissions: Rule[]; system?: unknown; [field: string]: unknown }
type Editor = {
  list(): readonly Agent[]
  update(id: string, update: (agent: Agent) => void): void
}

const FIELDS = ["description", "mode", "hidden", "color", "steps", "temperature", "topP"]

export function parseAgent(file: string, text: string): BundledAgent {
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text)
  if (!match) throw new Error(`${file}: no frontmatter`)
  const front = (parseYaml(match[1]!) ?? {}) as Record<string, unknown>
  const id = path.basename(file, ".md")
  const permissions = Array.isArray(front.permissions) ? (front.permissions as Rule[]) : []
  if (permissions[0]?.action !== "*" || permissions[0]?.resource !== "*" || permissions[0]?.effect !== "deny")
    throw new Error(`${file}: bundled agent rules must start with a "* * deny" catch-all`)
  return {
    id,
    name: typeof front.name === "string" ? front.name : id,
    system: match[2]!.trim(),
    permissions: permissions.map((rule) => ({ action: rule.action, resource: rule.resource, effect: rule.effect })),
    fields: Object.fromEntries(FIELDS.filter((key) => front[key] !== undefined).map((key) => [key, front[key]])),
  }
}

export function bundledAgents(root = path.join(PACKAGE_ROOT, "agents")): BundledAgent[] {
  return readdirSync(root)
    .filter((file) => file.endsWith(".md"))
    .sort()
    .map((file) => parseAgent(path.join(root, file), readFileSync(path.join(root, file), "utf8")))
}

/**
 * Every bundled prompt names itself (`Bundled identity: \`Sherlock\``). A definition without that
 * line is the person's own agent of the same name: it wins, like a person's skill does. A copy that
 * keeps it (the agent links earlier installers made) is replaced by this version's definition.
 */
export function ownedByPerson(agent: Agent | undefined, id: string) {
  const system = typeof agent?.system === "string" ? agent.system : ""
  return system.trim() !== "" && !system.includes(`Bundled identity: \`${id}\``)
}

const matches = (pattern: string, value: string) =>
  new RegExp(
    `^${pattern
      .split("*")
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*")}$`,
    "s",
  ).test(value)

const sameRule = (a: Rule, b: Rule) => a.action === b.action && a.resource === b.resource && a.effect === b.effect

function lastBlock(permissions: readonly Rule[], block: readonly Rule[]) {
  for (let i = permissions.length - block.length; i >= 0; i--)
    if (block.every((rule, k) => sameRule(rule, permissions[i + k]!))) return i
  return -1
}

function blockCount(permissions: readonly Rule[], block: readonly Rule[]) {
  let count = 0
  for (let i = 0; i + block.length <= permissions.length; i++)
    if (block.every((rule, k) => sameRule(rule, permissions[i + k]!))) count++
  return count
}

/**
 * The bundled rules decide: after their last occurrence come only the person's private overrides
 * (the plugin's `agents` option, appended after them on purpose) or rules the block already
 * decides the same way (host defaults such as `browser * deny`).
 */
export function bundledRulesInEffect(permissions: readonly Rule[], block: readonly Rule[], overrides: readonly Rule[] = []) {
  const start = lastBlock(permissions, block)
  if (start < 0) return false
  return permissions.slice(start + block.length).every((rule) => {
    if (overrides.some((override) => sameRule(override, rule))) return true
    const decided = block.filter((own) => matches(own.action, rule.action) && matches(own.resource, rule.resource)).at(-1)
    return decided?.effect === rule.effect
  })
}

/** True when applying the bundled definition would change this listed agent (or it is missing). */
export function bundledAgentNeedsEdit(agent: Agent | undefined, def: BundledAgent, overrides: readonly Rule[] = []) {
  if (!agent) return true
  if (ownedByPerson(agent, def.id)) return false
  // Other plugins may add to the prompt (an appended paragraph); the bundled prompt must survive whole.
  if (typeof agent.system !== "string" || !agent.system.includes(def.system)) return true
  if (bundledRulesInEffect(agent.permissions, def.permissions, overrides)) return false
  // Bounded: transforms re-run from the sources on every recompute, so two copies is the most
  // one pass can need; never grow further if a host rule lands after the block anyway.
  return blockCount(agent.permissions, def.permissions) < 2
}

/** Registers or refreshes each bundled agent. Idempotent on its own output. */
export function applyBundledAgents(
  editor: Editor,
  defs: readonly BundledAgent[],
  overrides: Record<string, { permissions?: Rule[] }> = {},
) {
  for (const def of defs) {
    const current = editor.list().find((agent) => String(agent.id) === def.id)
    const own = overrides[def.id]?.permissions ?? []
    if (!bundledAgentNeedsEdit(current, def, own)) continue
    editor.update(def.id, (draft) => {
      if (!draft.name) draft.name = def.name
      if (typeof draft.system !== "string" || !draft.system.includes(def.system)) draft.system = def.system
      Object.assign(draft, structuredClone(def.fields))
      draft.permissions ??= []
      if (!bundledRulesInEffect(draft.permissions, def.permissions, own) && blockCount(draft.permissions, def.permissions) < 2)
        draft.permissions.push(...def.permissions.map((rule) => ({ ...rule })))
    })
  }
}
