import { expect, test } from "bun:test"
import { applyReviewToolPermissions } from "../src/hosts/opencode/server"

test("review grants preserve the croqueur boundary and all other existing grants", () => {
  const agents = ["croqueur", "plan", "custom-reviewer", "explore", "build"].map((id) => ({
    id,
    permissions: [{ action: "*", resource: "*", effect: "deny" }],
  }))
  const original = structuredClone(agents[0]!.permissions)
  const editor = {
    list: () => agents,
    update: (id: string, update: (agent: (typeof agents)[number]) => void) => {
      update(agents.find((agent) => agent.id === id)!)
    },
  } as unknown as Parameters<typeof applyReviewToolPermissions>[0]

  applyReviewToolPermissions(editor, ["croqueur"])

  expect(agents[0]!.permissions).toEqual(original)
  for (const agent of agents.slice(1)) {
    expect(agent.permissions[0]).toEqual(original[0])
    // Every working agent now receives all review tools plus resolution
    // reporting; only the croqueur boundary stays untouched.
    expect(agent.permissions.slice(1).map((rule) => rule.action)).toEqual([
      "code_beaver_findings_get",
      "code_beaver_review_source",
      "code_beaver_review_capture",
      "code_beaver_review_publish",
      "code_beaver_explain_publish",
      "code_beaver_explain_prepare",
      "code_beaver_resolve",
    ])
  }
})

test("review grants have no hard-coded exclusion", () => {
  const agent = { id: "croqueur", permissions: [] as { action: string; resource: string; effect: string }[] }
  const editor = {
    list: () => [agent],
    update: (_id: string, update: (agent: typeof agent) => void) => update(agent),
  } as unknown as Parameters<typeof applyReviewToolPermissions>[0]
  applyReviewToolPermissions(editor)
  expect(agent.permissions.some((rule) => rule.action === "code_beaver_resolve")).toBe(true)
})

test("excluded primary agents keep the resolution pair; excluded subagents and hidden agents get nothing", () => {
  const deny = () => [{ action: "*", resource: "*", effect: "deny" }]
  const agents = [
    { id: "lead", mode: "primary", permissions: deny() },
    { id: "both", mode: "all", permissions: deny() },
    { id: "helper", mode: "subagent", permissions: deny() },
    { id: "internal", mode: "primary", hidden: true, permissions: deny() },
    { id: "optout", mode: "primary", permissions: [...deny(), { action: "code_beaver_resolve", resource: "*", effect: "deny" }] },
  ]
  const editor = {
    list: () => agents,
    update: (id: string, update: (agent: (typeof agents)[number]) => void) => update(agents.find((a) => a.id === id)!),
  } as unknown as Parameters<typeof applyReviewToolPermissions>[0]
  applyReviewToolPermissions(editor, agents.map((agent) => agent.id))
  const granted = (id: string) => agents.find((a) => a.id === id)!.permissions.slice(1).map((rule) => `${rule.action}:${rule.effect}`)
  expect(granted("lead")).toEqual(["code_beaver_findings_get:allow", "code_beaver_resolve:allow"])
  expect(granted("both")).toEqual(["code_beaver_findings_get:allow", "code_beaver_resolve:allow"])
  expect(granted("helper")).toEqual([])
  expect(granted("internal")).toEqual([])
  // An explicit rule in the agent stays authoritative.
  expect(granted("optout")).toEqual(["code_beaver_resolve:deny", "code_beaver_findings_get:allow"])
})
