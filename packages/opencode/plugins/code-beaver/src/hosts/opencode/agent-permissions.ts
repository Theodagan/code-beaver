import { readdirSync } from "node:fs"
import path from "node:path"
import { PACKAGE_ROOT } from "./bundled.ts"
import { applyBundledAgents, bundledAgentNeedsEdit, type BundledAgent } from "./bundled-agents.ts"

// Native files own these agents' complete boundaries, including private JSON overrides.
// Never append automatic grants after their user-supplied permission rules.
const bundledAgents = new Set(
  readdirSync(path.join(PACKAGE_ROOT, "agents"))
    .filter((file) => file.endsWith(".md"))
    .map((file) => file.slice(0, -3)),
)

type Rule = { action: string; resource: string; effect: "allow" | "deny" | "ask" }
type Agent = { id: unknown; permissions: Rule[]; mode?: unknown; hidden?: unknown; system?: unknown }
type Editor = {
  list(): readonly Agent[]
  update(id: string, update: (agent: Agent) => void): void
}

export const reviewToolActions = [
  "code_beaver_findings_get",
  "code_beaver_review_source",
  "code_beaver_review_capture",
  "code_beaver_review_publish",
  "code_beaver_explain_publish",
  "code_beaver_explain_prepare",
  "code_beaver_resolve",
]

/**
 * The resolution pair: reading current finding scope and reporting an integrated fix. Every
 * visible primary agent keeps it even when `toolGrantExclude` withholds the review tools, so any
 * agent that implements a fix can report it.
 */
export const resolutionToolActions = ["code_beaver_findings_get", "code_beaver_resolve"]

const isPrimary = (agent: Agent) => (agent.mode === "primary" || agent.mode === "all") && agent.hidden !== true

const matchesAction = (pattern: string, action: string) =>
  new RegExp(
    `^${pattern
      .split("*")
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*")}$`,
  ).test(action)

/** Per-agent private extensions from the plugin's `agents` option. */
export type AgentOverrides = Record<string, { permissions?: Rule[]; instructions?: string[] }>

/** Validates the `agents` option. Invalid configuration fails plugin setup loudly. */
export function parseAgentOverrides(value: unknown): AgentOverrides {
  if (value === undefined) return {}
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("agents must map agent IDs to { permissions?, instructions? }")
  const overrides: AgentOverrides = {}
  for (const [id, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      throw new Error(`agents.${id} must be an object with permissions and/or instructions`)
    const { permissions, instructions, ...rest } = entry as Record<string, unknown>
    const unknownKeys = Object.keys(rest)
    if (unknownKeys.length)
      throw new Error(
        `agents.${id} supports only permissions and instructions (got ${unknownKeys.join(", ")}); configure models and other fields in native agents.${id}`,
      )
    if (permissions !== undefined) {
      if (!Array.isArray(permissions)) throw new Error(`agents.${id}.permissions must be an array of rules`)
      for (const rule of permissions as Partial<Rule>[])
        if (
          typeof rule?.action !== "string" ||
          typeof rule?.resource !== "string" ||
          !["allow", "deny", "ask"].includes(rule?.effect as string)
        )
          throw new Error(`agents.${id}.permissions has an invalid rule ${JSON.stringify(rule)}`)
    }
    if (
      instructions !== undefined &&
      (!Array.isArray(instructions) || instructions.some((file) => typeof file !== "string" || !file.trim()))
    )
      throw new Error(`agents.${id}.instructions must be an array of file paths`)
    overrides[id] = {
      ...(permissions ? { permissions: (permissions as Rule[]).map(({ action, resource, effect }) => ({ action, resource, effect })) } : {}),
      ...(instructions ? { instructions: instructions as string[] } : {}),
    }
  }
  return overrides
}

const matchesRule = (pattern: string, value: string) =>
  new RegExp(
    `^${pattern
      .split("*")
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*")}$`,
    "s",
  ).test(value)

/** Whether every private rule is still the last match for its own action and resource. */
function overridesWin(permissions: readonly Rule[], rules: readonly Rule[]) {
  return rules.every(
    (grant) =>
      permissions
        .filter((rule) => matchesRule(rule.action, grant.action) && matchesRule(rule.resource, grant.resource))
        .at(-1)?.effect === grant.effect,
  )
}

/**
 * Appends each agent's private permission rules after every other rule, so they win over the
 * agent's own catch-alls (Markdown frontmatter rules load after native JSON `agents.<id>` rules).
 * Applies to bundled agents too: this is how their boundaries are extended privately.
 */
export function applyAgentOverrides(editor: Editor, overrides: AgentOverrides) {
  for (const agent of editor.list()) {
    const rules = overrides[String(agent.id)]?.permissions
    if (!rules?.length || overridesWin(agent.permissions, rules)) continue
    editor.update(String(agent.id), (draft) => {
      if (!overridesWin(draft.permissions, rules)) draft.permissions.push(...rules.map((rule) => ({ ...rule })))
    })
  }
}

export type AgentEditOptions = { exclude?: readonly string[]; overrides?: AgentOverrides; bundled?: readonly BundledAgent[] }

/**
 * Every Code Beaver agent edit, idempotent: applying it to its own output changes nothing. The
 * bundled agents first, then review-tool grants, then private overrides, so overrides stay last.
 */
export function applyAgentPermissions(
  editor: Editor,
  { exclude = [], overrides = {}, bundled = [] }: AgentEditOptions = {},
) {
  applyBundledAgents(editor as never, bundled, overrides)
  applyReviewToolPermissions(editor, exclude)
  applyAgentOverrides(editor, overrides)
}

/** True when applying the grants and overrides to a listed agent would still change its permissions. */
export function agentNeedsEdit(agent: Agent, { bundled: _bundled, ...options }: AgentEditOptions) {
  const draft: Agent = { ...agent, permissions: agent.permissions.map((rule) => ({ ...rule })) }
  applyAgentPermissions({ list: () => [draft], update: (_id, update) => update(draft) }, options)
  return draft.permissions.length !== agent.permissions.length
}

/** True when the edit is not in effect on these listed agents (a bundled agent missing or stale included). */
export function agentsNeedEdit(agents: readonly Agent[], options: AgentEditOptions) {
  const missing = (options.bundled ?? []).some((def) =>
    bundledAgentNeedsEdit(
      agents.find((agent) => String(agent.id) === def.id) as never,
      def,
      options.overrides?.[def.id]?.permissions ?? [],
    ),
  )
  return missing || agents.some((agent) => Array.isArray(agent.permissions) && agentNeedsEdit(agent, options))
}

type Registration = { dispose(): unknown }
type AgentHost = {
  agent: {
    transform(edit: (editor: Editor) => void): Promise<Registration>
    list(): Promise<unknown>
  }
  event: { subscribe(input: { types?: string[]; signal: AbortSignal }): AsyncIterable<unknown> }
}

/**
 * Registers the agent edit and re-registers it whenever agents change and the edit is no longer
 * in effect. File and config agent sources can register after plugins, so a one-shot transform
 * misses them (the review-tool grants never reached Markdown agents before this).
 */
export async function registerAgentPermissions(
  ctx: AgentHost,
  options: AgentEditOptions,
  onError: (error: Error) => void = () => {},
) {
  const edit = (editor: Editor) => applyAgentPermissions(editor, options)
  let registration = await ctx.agent.transform(edit)
  const abort = new AbortController()
  let disposed = false
  // The listing the last re-registration answered. Seeing it again means re-registering changed
  // nothing (another plugin or the host undoes the edit), so stop: each re-registration emits
  // `agent.updated`, and answering it again would loop forever.
  let answered: string | undefined
  const reconcile = async () => {
    const listed = (await ctx.agent.list()) as Agent[] | { data?: Agent[] }
    const agents = Array.isArray(listed) ? listed : (listed?.data ?? [])
    if (disposed || !agentsNeedEdit(agents, options)) return
    const snapshot = JSON.stringify(agents)
    if (snapshot === answered) return
    answered = snapshot
    const next = await ctx.agent.transform(edit)
    const previous = registration
    registration = next
    await previous.dispose()
  }
  const watching = (async () => {
    try {
      const events = ctx.event.subscribe({ types: ["agent.updated", "plugin.updated"], signal: abort.signal })
      // Also covers agents registered between the first transform and the subscription.
      await reconcile().catch((error) => onError(error as Error))
      for await (const _event of events) {
        if (disposed) break
        await reconcile().catch((error) => onError(error as Error))
      }
    } catch (error) {
      if (!abort.signal.aborted) onError(error as Error)
    }
  })()
  return {
    async dispose() {
      if (disposed) return
      disposed = true
      abort.abort()
      await watching
      await registration.dispose()
    },
  }
}

export function applyReviewToolPermissions(editor: Editor, exclude: readonly string[] = []) {
  for (const agent of editor.list()) {
    if (bundledAgents.has(String(agent.id))) continue
    const actions = !exclude.includes(String(agent.id))
      ? reviewToolActions
      : isPrimary(agent)
        ? resolutionToolActions
        : []
    if (!actions.length) continue
    editor.update(String(agent.id), (draft) => {
      for (const action of actions) {
        // Explicit tool rules (including tool-family wildcards) remain authoritative.
        // The general catch-all alone still receives the historical plugin defaults.
        if (draft.permissions.some((rule) => rule.action !== "*" && matchesAction(rule.action, action))) continue
        draft.permissions.push({ action, resource: "*", effect: "allow" })
      }
    })
  }
}
