// Sherlock, debug and hound registered by the plugin must decide every permission exactly as the
// Markdown files linked by earlier installers did, under the composition OpenCode 2.5 applies
// (probed live): native defaults → plugin edits registered before the sources → global JSON rules,
// agents.<id> JSON, Markdown frontmatter → host defaults → edits re-registered after the sources.
import { describe, expect, test } from "bun:test"
import {
  applyBundledAgents,
  bundledAgents,
  bundledRulesInEffect,
  parseAgent,
  type BundledAgent,
  type Rule,
} from "../src/hosts/opencode/bundled-agents"
import { agentsNeedEdit, registerAgentPermissions } from "../src/hosts/opencode/agent-permissions"
import { applySharedInstruction } from "../src/hosts/opencode/agent-instructions"
import { PACKAGE_ROOT } from "../src/hosts/opencode/bundled"
import { readFileSync } from "node:fs"
import path from "node:path"

type Agent = { id: string; permissions: Rule[]; system?: string; [field: string]: unknown }

const NATIVE_DEFAULTS: Rule[] = [
  { action: "*", resource: "*", effect: "allow" },
  { action: "read", resource: "*.env", effect: "ask" },
]
const HOST_DEFAULTS: Rule[] = [
  { action: "browser", resource: "*", effect: "deny" },
  { action: "skill", resource: "browser", effect: "deny" },
]
const GLOBAL: Rule[] = [
  { action: "external_directory", resource: "*", effect: "ask" },
  { action: "external_directory", resource: "/Users/me/.plannotator/plans/**", effect: "allow" },
  { action: "omnara_cloud_plan_read", resource: "*", effect: "allow" },
  { action: "subagent", resource: "croqueur", effect: "ask" },
]

const glob = (pattern: string, value: string) =>
  new RegExp(`^${pattern.split("*").map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "s").test(value)
const decide = (rules: readonly Rule[], action: string, resource: string) =>
  rules.filter((rule) => glob(rule.action, action) && glob(rule.resource, resource)).at(-1)?.effect

type Config = Record<string, { model?: string; steps?: number; permissions?: Rule[] }>
type MarkdownFile = { id: string; system: string; fields?: Record<string, unknown>; permissions: Rule[] }

/** OpenCode's agent composition, as probed: edits registered before the sources run first. */
function host({ config = {}, files = [], after = [] }: { config?: Config; files?: MarkdownFile[]; after?: ((agents: Agent[]) => void)[] }) {
  type Edit = (editor: { list(): Agent[]; update(id: string, fn: (a: Agent) => void): void }) => void
  let early: Edit[] = []
  let late: Edit[] = []
  let sourcesReady = false
  let registrations = 0
  const events: ((event: unknown) => void)[] = []
  const editor = (agents: Agent[]) => ({
    list: () => agents,
    update(id: string, fn: (agent: Agent) => void) {
      let agent = agents.find((a) => a.id === id)
      if (!agent) agents.push((agent = { id, name: id, permissions: [] }))
      fn(agent)
    },
  })
  const materialize = () => {
    const agents: Agent[] = [{ id: "build", name: "Build", mode: "primary", permissions: [...NATIVE_DEFAULTS] }]
    for (const edit of early) edit(editor(agents))
    if (sourcesReady) {
      const ids = new Set([...Object.keys(config), ...files.map((f) => f.id)])
      for (const id of ids) {
        let agent = agents.find((a) => a.id === id)
        if (!agent) agents.push((agent = { id, name: id, permissions: [...NATIVE_DEFAULTS] }))
        const file = files.find((f) => f.id === id)
        if (config[id]?.model) agent.model = config[id]!.model
        if (config[id]?.steps) agent.steps = config[id]!.steps
        if (file) Object.assign(agent, { system: file.system, ...(file.fields ?? {}) })
      }
      for (const agent of agents) {
        agent.permissions.push(...GLOBAL, ...(config[agent.id]?.permissions ?? []))
        agent.permissions.push(...(files.find((f) => f.id === agent.id)?.permissions ?? []))
        agent.permissions.push(...HOST_DEFAULTS)
      }
    }
    for (const edit of late) edit(editor(agents))
    // Other plugins' edits that land after everything (runway-strip appends a prompt paragraph).
    for (const edit of after) edit(agents)
    return agents
  }
  return {
    get registrations() {
      return registrations
    },
    materialize,
    loadSources() {
      sourcesReady = true
      for (const listener of events) listener({ type: "agent.updated" })
    },
    ctx: {
      agent: {
        async transform(edit: Edit) {
          registrations++
          // One registration each, even for the same function (the plugin re-registers its edit).
          const entry: Edit = (editor) => edit(editor)
          if (sourcesReady) late = [...late, entry]
          else early = [...early, entry]
          // Like OpenCode, every registration change recomputes agents and announces it.
          const announce = () => queueMicrotask(() => events.forEach((listener) => listener({ type: "agent.updated" })))
          announce()
          return {
            dispose: () => {
              early = early.filter((e) => e !== entry)
              late = late.filter((e) => e !== entry)
              announce()
            },
          }
        },
        async list() {
          return materialize()
        },
      },
      event: {
        subscribe({ signal }: { signal: AbortSignal }) {
          const queue: unknown[] = []
          let wake: (() => void) | undefined
          events.push((event) => (queue.push(event), wake?.()))
          return {
            async *[Symbol.asyncIterator]() {
              while (!signal.aborted) {
                if (queue.length) {
                  yield queue.shift()
                  continue
                }
                await new Promise<void>((resolve) => {
                  wake = resolve
                  signal.addEventListener("abort", () => resolve(), { once: true })
                })
              }
            },
          }
        },
      },
    },
  }
}

/** Every (action, resource) any rule involved names: the decisions that must not change. */
function probes(defs: readonly BundledAgent[], extra: Rule[] = []) {
  const seen = new Map<string, [string, string]>()
  for (const rule of [...defs.flatMap((d) => d.permissions), ...GLOBAL, ...HOST_DEFAULTS, ...extra]) {
    const action = rule.action.replace(/\*/g, "x")
    const resource = rule.resource.replace(/\*/g, "x")
    seen.set(`${action}\u0000${resource}`, [action, resource])
    seen.set(`${action}\u0000zz-unlisted`, [action, "zz-unlisted"])
  }
  return [...seen.values()]
}

async function settle(h: ReturnType<typeof host>, options: Parameters<typeof registerAgentPermissions>[1]) {
  const registration = await registerAgentPermissions(h.ctx as never, options, (error) => {
    throw error
  })
  h.loadSources()
  for (let i = 0; i < 20; i++) await Bun.sleep(5)
  return registration
}

const defs = bundledAgents()
const asMarkdown = (def: BundledAgent): MarkdownFile => ({ id: def.id, system: def.system, fields: def.fields, permissions: def.permissions })

describe("bundled agents registered by the plugin", () => {
  test("the shipped definitions parse, start with a catch-all deny and name themselves", () => {
    expect(defs.map((d) => d.id)).toEqual(["Sherlock", "debug", "hound"])
    for (const def of defs) {
      expect(def.permissions[0]).toEqual({ action: "*", resource: "*", effect: "deny" })
      expect(def.system).toContain(`Bundled identity: \`${def.id}\``)
      expect(def.system.startsWith("---")).toBe(false)
    }
    expect(defs[0]!.fields).toMatchObject({ mode: "primary", steps: 50, color: "#397b85" })
    expect(defs[1]!.fields.mode).toBe("subagent")
  })

  test("decide every permission exactly as the linked Markdown files did", async () => {
    const config: Config = {
      hound: { model: "opencode-go/deepseek-v4.1-flash" },
      Sherlock: { permissions: [{ action: "skill", resource: "plannotator", effect: "allow" }] },
    }
    const before = host({ config, files: defs.map(asMarkdown) })
    const after = host({ config })
    await (await settle(before, {})).dispose()
    const registration = await settle(after, { bundled: defs })
    const [old, now] = [before.materialize(), after.materialize()]
    for (const def of defs) {
      const a = old.find((x) => x.id === def.id)!
      const b = now.find((x) => x.id === def.id)!
      expect(b.system).toBe(a.system!)
      expect({ mode: b.mode, steps: b.steps, color: b.color, model: b.model }).toEqual({
        mode: a.mode,
        steps: a.steps,
        color: a.color,
        model: a.model,
      })
      for (const [action, resource] of probes(defs, config.Sherlock!.permissions))
        expect(`${def.id} ${action} ${resource} ${decide(b.permissions, action, resource)}`).toBe(
          `${def.id} ${action} ${resource} ${decide(a.permissions, action, resource)}`,
        )
    }
    // The native model setting still applies to a plugin agent.
    expect(now.find((x) => x.id === "hound")!.model).toBe("opencode-go/deepseek-v4.1-flash")
    expect(agentsNeedEdit(now, { bundled: defs })).toBe(false)
    await registration.dispose()
  })

  test("private overrides still win, and the edit settles without re-registering forever", async () => {
    const overrides = { Sherlock: { permissions: [{ action: "generate_image", resource: "*", effect: "ask" as const }] } }
    const h = host({})
    const registration = await settle(h, { bundled: defs, overrides })
    const sherlock = h.materialize().find((a) => a.id === "Sherlock")!
    expect(decide(sherlock.permissions, "generate_image", "x")).toBe("ask")
    expect(decide(sherlock.permissions, "subagent", "croqueur")).toBe(decide(defs[0]!.permissions, "subagent", "croqueur"))
    expect(h.registrations).toBeLessThanOrEqual(2)
    await registration.dispose()
  })

  test("another plugin appending to the prompt keeps its paragraph and the edit settles", async () => {
    const strip = "\n\nBefore explicit strip operations, load the `runway-strip` skill."
    const h = host({ after: [(agents) => agents.forEach((a) => a.system !== undefined && (a.system += strip))] })
    const registration = await settle(h, { bundled: defs })
    for (const def of defs) expect(h.materialize().find((a) => a.id === def.id)!.system).toBe(def.system + strip)
    expect(h.registrations).toBeLessThanOrEqual(2)
    await registration.dispose()
  })

  test("never re-registers forever when something keeps undoing the edit", async () => {
    // A host or plugin rule that always lands after the edit and drops the review grants.
    const h = host({ after: [(agents) => agents.forEach((a) => (a.permissions = a.permissions.filter((r) => !r.action.startsWith("code_beaver_"))))] })
    const registration = await settle(h, { bundled: defs })
    const settled = h.registrations
    for (let i = 0; i < 40; i++) await Bun.sleep(5)
    expect(h.registrations).toBe(settled)
    expect(settled).toBeLessThanOrEqual(4)
    await registration.dispose()
  })

  test("a person's own agent file of the same name wins", async () => {
    const mine: MarkdownFile = {
      id: "Sherlock",
      system: "My own detective.",
      permissions: [{ action: "*", resource: "*", effect: "allow" }],
    }
    const h = host({ files: [mine] })
    const registration = await settle(h, { bundled: defs })
    const sherlock = h.materialize().find((a) => a.id === "Sherlock")!
    expect(sherlock.system).toBe("My own detective.")
    expect(decide(sherlock.permissions, "edit", "src/x.ts")).toBe("allow")
    await registration.dispose()
  })

  test("a stale copy linked by an earlier installer is replaced by this version", async () => {
    const def = defs[0]!
    const stale: MarkdownFile = {
      id: "Sherlock",
      system: `# Old Sherlock\n\nBundled identity: \`Sherlock\`. Old text.`,
      fields: { mode: "primary", steps: 10 },
      permissions: [{ action: "*", resource: "*", effect: "deny" }, { action: "edit", resource: "*", effect: "allow" }],
    }
    const h = host({ files: [stale] })
    const registration = await settle(h, { bundled: defs })
    const sherlock = h.materialize().find((a) => a.id === "Sherlock")!
    expect(sherlock.system).toBe(def.system)
    expect(sherlock.steps).toBe(50)
    expect(decide(sherlock.permissions, "edit", "src/x.ts")).toBe(decide(def.permissions, "edit", "src/x.ts"))
    await registration.dispose()
  })

  test("in effect: host defaults after the block are harmless, a global rule after it is not", () => {
    const block = defs[0]!.permissions
    expect(bundledRulesInEffect([...GLOBAL, ...block, ...HOST_DEFAULTS], block)).toBe(true)
    expect(bundledRulesInEffect([...block, ...GLOBAL], block)).toBe(false)
    const override = { action: "generate_image", resource: "*", effect: "ask" as const }
    expect(bundledRulesInEffect([...block, override], block, [override])).toBe(true)
  })

  test("applying the edit to its own output changes nothing", () => {
    const agents: Agent[] = []
    const editor = {
      list: () => agents,
      update(id: string, fn: (a: Agent) => void) {
        let agent = agents.find((a) => a.id === id)
        if (!agent) agents.push((agent = { id, permissions: [] }))
        fn(agent)
      },
    }
    applyBundledAgents(editor as never, defs)
    const snapshot = JSON.stringify(agents)
    applyBundledAgents(editor as never, defs)
    expect(JSON.stringify(agents)).toBe(snapshot)
  })

  test("a definition without a leading catch-all deny is refused", () => {
    expect(() =>
      parseAgent("x/bad.md", "---\nname: bad\npermissions:\n  - action: read\n    resource: \"*\"\n    effect: allow\n---\nbody"),
    ).toThrow(/catch-all/)
  })
})

describe("resolution instruction shipped by the plugin", () => {
  const text = readFileSync(path.join(PACKAGE_ROOT, "instructions", "code-beaver-resolution.md"), "utf8")
  test("is added once to every request, and not again when an old instructions entry already carries it", () => {
    const fresh = { system: [{ text: "You are an agent." }] }
    applySharedInstruction(fresh, text)
    applySharedInstruction(fresh, text)
    expect(fresh.system.map((part) => part.text)).toEqual(["You are an agent.", text])
    const configured = { system: [{ text: `Instructions from: ~/.code-beaver/opencode/instructions/code-beaver-resolution.md\n${text}` }] }
    applySharedInstruction(configured, text)
    expect(configured.system).toHaveLength(1)
    expect(text.split("\n", 1)[0]).toBe("# Code Beaver finding resolution (scoped)")
  })
})
