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
      "code_beaver_browser_feedback",
      "code_beaver_browser_status",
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
