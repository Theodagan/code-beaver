import { readdirSync } from "node:fs"
import path from "node:path"
import { PACKAGE_ROOT } from "./bundled.ts"

// Native files own these agents' complete boundaries, including private JSON overrides.
// Never append automatic grants after their user-supplied permission rules.
const bundledAgents = new Set(
  readdirSync(path.join(PACKAGE_ROOT, "agents"))
    .filter((file) => file.endsWith(".md"))
    .map((file) => file.slice(0, -3)),
)

type Rule = { action: string; resource: string; effect: "allow" | "deny" | "ask" }
type Agent = { id: unknown; permissions: Rule[] }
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
  "code_beaver_browser_feedback",
  "code_beaver_browser_status",
  "code_beaver_resolve",
]

const matchesAction = (pattern: string, action: string) =>
  new RegExp(
    `^${pattern
      .split("*")
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*")}$`,
  ).test(action)

export function applyReviewToolPermissions(editor: Editor, exclude: readonly string[] = []) {
  for (const agent of editor.list()) {
    if (exclude.includes(String(agent.id)) || bundledAgents.has(String(agent.id))) continue
    editor.update(String(agent.id), (draft) => {
      for (const action of reviewToolActions) {
        // Explicit tool rules (including tool-family wildcards) remain authoritative.
        // The general catch-all alone still receives the historical plugin defaults.
        if (draft.permissions.some((rule) => rule.action !== "*" && matchesAction(rule.action, action))) continue
        draft.permissions.push({ action, resource: "*", effect: "allow" })
      }
    })
  }
}
