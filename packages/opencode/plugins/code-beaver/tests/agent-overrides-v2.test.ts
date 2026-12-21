import { describe, expect, test } from "bun:test"
import {
  agentNeedsEdit,
  applyAgentOverrides,
  parseAgentOverrides,
  registerAgentPermissions,
} from "../src/hosts/opencode/agent-permissions"

type Rule = { action: string; resource: string; effect: "allow" | "deny" | "ask" }
type Agent = { id: string; permissions: Rule[] }

const last = (agent: Agent, action: string, resource = "*") =>
  agent.permissions
    .filter((rule) => new RegExp(`^${rule.action.replace(/\*/g, ".*")}$`).test(action))
    .filter((rule) => new RegExp(`^${rule.resource.replace(/\*/g, ".*")}$`).test(resource))
    .at(-1)?.effect

const editorOf = (agents: Agent[]) => ({
  list: () => agents,
  update: (id: string, update: (agent: Agent) => void) => update(agents.find((agent) => agent.id === id)!),
})

/** A bundled agent as OpenCode merges it: native JSON rules first, then the Markdown catch-all. */
const sherlock = (): Agent => ({
  id: "Sherlock",
  permissions: [
    { action: "skill", resource: "plannotator", effect: "allow" }, // native agents.Sherlock (loses)
    { action: "*", resource: "*", effect: "deny" }, // Markdown frontmatter catch-all
    { action: "skill", resource: "code-beaver-*", effect: "allow" },
  ],
})

describe("agents option: private permission rules", () => {
  test("appended rules beat the agent's own catch-all, bundled agents included", () => {
    const agent = sherlock()
    expect(last(agent, "skill", "plannotator")).toBe("deny")
    applyAgentOverrides(editorOf([agent]), {
      Sherlock: { permissions: [{ action: "skill", resource: "plannotator", effect: "allow" }] },
    })
    expect(last(agent, "skill", "plannotator")).toBe("allow")
    expect(last(agent, "skill", "other")).toBe("deny")
  })

  test("is idempotent and only touches configured agents", () => {
    const agent = sherlock()
    const other: Agent = { id: "plan", permissions: [{ action: "*", resource: "*", effect: "allow" }] }
    const overrides = { Sherlock: { permissions: [{ action: "subagent", resource: "moriarty", effect: "allow" as const }] } }
    applyAgentOverrides(editorOf([agent, other]), overrides)
    const length = agent.permissions.length
    applyAgentOverrides(editorOf([agent, other]), overrides)
    expect(agent.permissions.length).toBe(length)
    expect(other.permissions).toEqual([{ action: "*", resource: "*", effect: "allow" }])
    expect(agentNeedsEdit(agent, { overrides })).toBe(false)
  })

  test("a private deny can narrow an agent too", () => {
    const agent: Agent = { id: "hound", permissions: [{ action: "webfetch", resource: "*", effect: "allow" }] }
    applyAgentOverrides(editorOf([agent]), { hound: { permissions: [{ action: "webfetch", resource: "*", effect: "deny" }] } })
    expect(last(agent, "webfetch")).toBe("deny")
  })

  test("invalid configuration fails loudly", () => {
    expect(parseAgentOverrides(undefined)).toEqual({})
    expect(() => parseAgentOverrides([])).toThrow()
    expect(() => parseAgentOverrides({ Sherlock: { permissions: [{ action: "x", resource: "*", effect: "maybe" }] } })).toThrow()
    expect(() => parseAgentOverrides({ Sherlock: { model: "x/y" } })).toThrow(/native agents.Sherlock/)
    expect(() => parseAgentOverrides({ Sherlock: { instructions: [""] } })).toThrow()
    expect(
      parseAgentOverrides({
        Sherlock: { permissions: [{ action: "x", resource: "*", effect: "allow", extra: 1 }], instructions: ["a.md"] },
      }),
    ).toEqual({ Sherlock: { permissions: [{ action: "x", resource: "*", effect: "allow" }], instructions: ["a.md"] } })
  })
})

describe("agent edits reach agents registered after the plugin", () => {
  /** A host whose Markdown agents register after the plugin's first transform. */
  function lateHost() {
    const sources: Agent[] = [{ id: "plan", permissions: [{ action: "*", resource: "*", effect: "allow" }] }]
    let transforms: ((editor: ReturnType<typeof editorOf>) => void)[] = []
    let push: ((event: unknown) => void) | undefined
    const queue: unknown[] = []
    const materialize = () => {
      const agents = sources.map((agent) => ({ id: agent.id, permissions: agent.permissions.map((rule) => ({ ...rule })) }))
      for (const transform of transforms) transform(editorOf(agents))
      return agents
    }
    const emit = (event: unknown) => (push ? (push(event), (push = undefined)) : queue.push(event))
    return {
      registerMarkdown(agent: Agent) {
        sources.push(agent)
        emit({ type: "agent.updated" })
      },
      materialize,
      ctx: {
        agent: {
          async transform(edit: (editor: ReturnType<typeof editorOf>) => void) {
            transforms = [...transforms, edit]
            return {
              dispose: () => {
                transforms = transforms.filter((entry) => entry !== edit)
              },
            }
          },
          async list() {
            return materialize()
          },
        },
        event: {
          subscribe({ signal }: { signal: AbortSignal }) {
            return {
              async *[Symbol.asyncIterator]() {
                while (!signal.aborted) {
                  if (queue.length) {
                    yield queue.shift()
                    continue
                  }
                  const event = await new Promise((resolve) => {
                    push = resolve
                    signal.addEventListener("abort", () => resolve(undefined), { once: true })
                  })
                  if (signal.aborted) return
                  yield event
                }
              },
            }
          },
        },
      },
    }
  }

  test("review-tool grants and private rules apply to a late Markdown agent", async () => {
    const host = lateHost()
    const registration = await registerAgentPermissions(host.ctx as never, {
      overrides: { Sherlock: { permissions: [{ action: "skill", resource: "plannotator", effect: "allow" }] } },
    })
    host.registerMarkdown(sherlock())
    host.registerMarkdown({ id: "moriarty", permissions: [{ action: "*", resource: "*", effect: "deny" }] })
    await Bun.sleep(20)
    const agents = host.materialize()
    const byId = Object.fromEntries(agents.map((agent) => [agent.id, agent]))
    expect(last(byId.Sherlock!, "skill", "plannotator")).toBe("allow")
    expect(last(byId.moriarty!, "code_beaver_findings_get")).toBe("allow")
    // Bundled agents keep owning their boundaries: no automatic review-tool grant is appended.
    expect(byId.Sherlock!.permissions.some((rule) => rule.action === "code_beaver_findings_get")).toBe(false)
    // Re-registration replaces the edit rather than stacking duplicates.
    expect(agents.every((agent) => !agentNeedsEdit(agent, { overrides: { Sherlock: { permissions: [{ action: "skill", resource: "plannotator", effect: "allow" }] } } }))).toBe(true)
    await registration.dispose()
  })
})
