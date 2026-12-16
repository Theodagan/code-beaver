// Pure role-resolution contract: `resolveAgentRoles(agents, settings)` decides which agent
// runs each dispatch role from the checkout's settings, with dynamic, stale-tolerant fallbacks.
import { describe, expect, test } from "bun:test"
import { agentEdits, resolveAgentRoles } from "../src/modules/dispatch/domain/agent-roles"
import type { RoleAgent } from "../src/modules/dispatch/domain/agent-roles"

const agent = (id: string, overrides: Partial<RoleAgent> = {}): RoleAgent => ({ id, ...overrides })

/** A small, realistic agent directory: two read-only primaries, an editing build, a hidden subagent. */
const directory: RoleAgent[] = [
  agent("plan", { name: "Plan", mode: "primary", permissions: [{ action: "*", resource: "*", effect: "deny" }] }),
  agent("Sherlock", { mode: "primary", permissions: [{ action: "edit", resource: "*", effect: "deny" }] }),
  agent("build", { name: "Build", mode: "primary", permissions: [{ action: "edit", resource: "*", effect: "allow" }] }),
  agent("perceval", { mode: "subagent", permissions: [{ action: "edit", resource: "*", effect: "allow" }] }),
  agent("secret", { mode: "subagent", hidden: true }),
]

describe("agentEdits", () => {
  test("the last matching wildcard edit rule wins; without rules the agent may edit", () => {
    expect(agentEdits({ id: "a" })).toBe(true)
    expect(
      agentEdits({
        id: "a",
        permissions: [{ action: "edit", resource: "*", effect: "deny" }, { action: "edit", resource: "*", effect: "allow" }],
      }),
    ).toBe(true)
    expect(
      agentEdits({
        id: "a",
        permissions: [{ action: "edit", resource: "*", effect: "allow" }, { action: "edit", resource: "*", effect: "deny" }],
      }),
    ).toBe(false)
    // An unrelated rule does not set the editing capability.
    expect(
      agentEdits({ id: "a", permissions: [{ action: "bash", resource: "*", effect: "deny" }] }),
    ).toBe(true)
  })
})

describe("resolveAgentRoles fallbacks", () => {
  test("unset roles: built-in plan/build win, further fallbacks follow edit capability", () => {
    expect(resolveAgentRoles(directory)).toEqual({
      plan: "plan",
      task: "build",
      fixNow: "build",
      reviewer: "Sherlock",
    })
  })

  test("plan: built-in plan, else the first visible primary that denies edit", () => {
    // Without a built-in plan agent, the first read-only visible primary takes the role.
    expect(resolveAgentRoles(directory.filter((a) => a.id !== "plan")).plan).toBe("Sherlock")
    // Fix Now mirrors the resolved task role unless explicitly set.
    expect(resolveAgentRoles(directory, { taskAgent: "perceval" }).fixNow).toBe("perceval")
    expect(resolveAgentRoles(directory, { fixNowAgent: "Sherlock" }).fixNow).toBe("Sherlock")
  })

  test("task: built-in build, else the first visible primary that allows edit; settings may pick any visible agent", () => {
    const noBuild = resolveAgentRoles(directory.filter((a) => a.id !== "build"))
    // Without a built-in or an editing primary, the role stays unassigned.
    expect(noBuild.task).toBeUndefined()
    // The explicit task role may resolve to any visible agent (a subagent works).
    expect(resolveAgentRoles(directory, { taskAgent: "perceval" }).task).toBe("perceval")
    // A hidden agent is never a valid task fallback either way.
    expect(resolveAgentRoles([directory[4]!], { taskAgent: "secret" }).task).toBeUndefined()
    expect(resolveAgentRoles([directory[4]!]).task).toBeUndefined()
  })

  test("reviewer: visible primary that denies edit, never the plan agent, else the plan agent itself", () => {
    // Sherlock comes before plan but is excluded only after being chosen? No: the plan agent is excluded.
    expect(resolveAgentRoles(directory).reviewer).toBe("Sherlock")
    const noSherlock = resolveAgentRoles(directory.filter((a) => a.id !== "Sherlock"))
    expect(noSherlock.reviewer).toBe("plan")
  })

  test("explicit settings win for every role", () => {
    expect(resolveAgentRoles(directory, { planAgent: "Sherlock" }).plan).toBe("Sherlock")
    expect(resolveAgentRoles(directory, { taskAgent: "perceval" }).task).toBe("perceval")
    expect(resolveAgentRoles(directory, { fixNowAgent: "perceval" }).fixNow).toBe("perceval")
    expect(resolveAgentRoles(directory, { reviewerId: "build" }).reviewer).toBe("build")
  })

  test("stale agent ids fall back exactly like unset roles; reviews and plan never resolve to a hidden agent", () => {
    // A stale setting name must not resurrect a hidden or missing agent.
    expect(resolveAgentRoles(directory, { planAgent: "secret" })).toEqual({
      plan: "plan",
      task: "build",
      fixNow: "build",
      reviewer: "Sherlock",
    })
    expect(resolveAgentRoles(directory, { taskAgent: "ghost", fixNowAgent: "ghost" })).toEqual({
      plan: "plan",
      task: "build",
      fixNow: "build",
      reviewer: "Sherlock",
    })
    // A stale reviewer falls back to the dynamic rule, not to the stale id.
    expect(resolveAgentRoles(directory, { reviewerId: "secret" }).reviewer).toBe("Sherlock")
    // With the plan agent resolved first, the reviewer's own fallback skips it: Sherlock.
    expect(resolveAgentRoles(directory, { reviewerId: "ghost", planAgent: "plan" }).reviewer).toBe("Sherlock")
  })

  test("hidden agents are invisible to every dynamic fallback across roles", () => {
    const hiddenOnly = resolveAgentRoles([agent("secret", { mode: "primary", hidden: true })])
    expect(hiddenOnly).toEqual({ plan: undefined, task: undefined, fixNow: undefined, reviewer: undefined })
  })

  test("each role picks from the narrow sets it validates", () => {
    // Dynamic fallbacks for task/fixNow use visible primaries; a subagent only qualifies
    // when the setting names it explicitly (its validity is "any visible agent").
    const all = resolveAgentRoles([
      agent("worker", { mode: "subagent", permissions: [{ action: "edit", resource: "*", effect: "allow" }] }),
    ])
    expect(all.task).toBeUndefined()
    expect(all.fixNow).toBeUndefined()
    expect(all.plan).toBeUndefined()
    expect(all.reviewer).toBeUndefined()
    const explicit = resolveAgentRoles(
      [agent("worker", { mode: "subagent", permissions: [{ action: "edit", resource: "*", effect: "allow" }] })],
      { taskAgent: "worker", fixNowAgent: "worker" },
    )
    expect(explicit.task).toBe("worker")
    expect(explicit.fixNow).toBe("worker")
    // mode "all" counts as primary-eligible for the chat-switching roles.
    const modeAll = resolveAgentRoles([
      agent("broad", { mode: "all", permissions: [{ action: "edit", resource: "*", effect: "deny" }] }),
    ])
    expect(modeAll.plan).toBe("broad")
    expect(modeAll.reviewer).toBe("broad")
    expect(modeAll.task).toBeUndefined()
  })

  test("the reviewer excludes the resolved plan agent before falling back to the plan agent itself", () => {
    // plan is set to an agent that would otherwise be the first deny-edit primary reviewer pick.
    const roles = resolveAgentRoles(
      [
        agent("plana", { mode: "primary", permissions: [{ action: "edit", resource: "*", effect: "deny" }] }),
        agent("build", { mode: "primary", permissions: [{ action: "edit", resource: "*", effect: "allow" }] }),
      ],
      { planAgent: "plana" },
    )
    expect(roles.plan).toBe("plana")
    expect(roles.reviewer).toBe("plana")
    // With another read-only primary present, the reviewer skips the plan agent.
    const withSecond = resolveAgentRoles(
      [
        agent("plana", { mode: "primary", permissions: [{ action: "edit", resource: "*", effect: "deny" }] }),
        agent("meta", { mode: "primary", permissions: [{ action: "edit", resource: "*", effect: "deny" }] }),
        agent("build", { mode: "primary", permissions: [{ action: "edit", resource: "*", effect: "allow" }] }),
      ],
      { planAgent: "plana" },
    )
    expect(withSecond.reviewer).toBe("meta")
  })

  test("empty directories resolve to undefined everywhere", () => {
    expect(resolveAgentRoles([], { planAgent: "plan" })).toEqual({
      plan: undefined,
      task: undefined,
      fixNow: undefined,
      reviewer: undefined,
    })
  })

  test("a custom editing primary replaces a missing built-in build, and subagent chat settings fall back", () => {
    const custom = directory.filter((entry) => entry.id !== "build")
    custom.push(agent("implementer", { mode: "all", permissions: [{ action: "edit", resource: "*", effect: "allow" }] }))
    expect(resolveAgentRoles(custom, { planAgent: "perceval", reviewerId: "perceval" })).toEqual({
      plan: "plan", task: "implementer", fixNow: "implementer", reviewer: "Sherlock",
    })
  })
})

describe("settings round-trip (options object, role clear)", () => {
  test("findings.updateSettings stores each role id and clearing falls back to the resolver", async () => {
    const { MemoryStorage, seed, checkout } = await import("./helpers-v2")
    const { wireFindingsService: createFindingsService } = await import("../src/main/services")
    const storage = new MemoryStorage()
    const { context } = await seed(storage)
    const service = createFindingsService(storage, () => 100)
    const current = await service.get(context)
    // One object per call; every field is optional and absent fields are untouched.
    const { revision } = await service.updateSettings(context, current.revision, {
      base: "main",
      reviewerId: "Sherlock",
      planAgent: "plan",
      taskAgent: "perceval",
      fixNowAgent: "build",
    })
    expect((await service.get(context)).settings).toEqual({
      reviewerId: "Sherlock",
      planAgent: "plan",
      taskAgent: "perceval",
      fixNowAgent: "build",
      base: "main",
    })
    // An unspecified role is preserved; sending it clears the stored id.
    const next = await service.updateSettings(context, revision, {
      base: "HEAD",
      planAgent: "",
      reviewerId: "",
    })
    expect(next.revision).toBeGreaterThan(revision)
    const after = await service.get(context)
    expect(after.settings).toEqual({ taskAgent: "perceval", fixNowAgent: "build", base: "HEAD" })
    const french = await service.updateSettings(context, after.revision, { base: "HEAD", reportLanguage: "french" })
    const unrelated = await service.updateSettings(context, french.revision, { base: "HEAD", taskAgent: "build" })
    expect(unrelated.settings.reportLanguage).toBe("french")
  })
})

describe("settings response shape", () => {
  test("the settings dialog payload is agents + resolved roles, not reviewers", async () => {
    const { settingsResponse } = await import("../src/ui/state/rpc-client")
    const response = {
      revision: 3,
      settings: {},
      resolvedBase: "origin/main",
      agents: [
        { id: "plan", name: "Plan", mode: "primary", edits: false },
        { id: "build", name: "Build", mode: "primary", edits: true },
      ],
      roles: { plan: "plan", task: "build", fixNow: "build", reviewer: "plan" },
    }
    const parsed = settingsResponse(response)
    expect(parsed.agents.map((agent) => agent.id).sort()).toEqual(["build", "plan"])
    expect(parsed.roles).toEqual({ plan: "plan", task: "build", fixNow: "build", reviewer: "plan" })
    // Malformed agent rows and unknown role ids are rejected at the boundary.
    expect(() => settingsResponse({ ...response, agents: [{ id: "build" }] })).toThrow("Invalid settings response")
    expect(() => settingsResponse({ ...response, roles: { task: 7 } })).toThrow("Invalid settings response")
    expect(() => settingsResponse({ ...response, agents: undefined })).toThrow("Invalid settings response")
    expect(() => settingsResponse({ ...response, roles: [] })).toThrow("Invalid settings response")
    expect(settingsResponse({ ...response, fallbacks: { task: "build" } }).fallbacks?.task).toBe("build")
    expect(() => settingsResponse({ ...response, fallbacks: { task: 3 } })).toThrow("Invalid role fallbacks")
  })
})
