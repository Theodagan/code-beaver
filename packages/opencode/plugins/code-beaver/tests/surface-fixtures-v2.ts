import { createCheckoutStore } from "../src/modules/findings/adapters/driven/checkout-store.adapter"
import { MAX_RETENTION_MS } from "../src/modules/findings/domain/checkout-state"
import { resolveAgentRoles } from "../src/modules/dispatch/domain/agent-roles"
import type { RoleAgent } from "../src/modules/dispatch/domain/agent-roles"
import type { ReviewFindingDraft } from "../src/contracts/review"
import { memoryChatSession } from "./fakes-v2"

/** The fixture agent directory; resolves exactly like the host-side wiring would. */
export const FIXTURE_AGENTS: RoleAgent[] = [
  { id: "plan", name: "Plan", mode: "primary", permissions: [{ action: "*", resource: "*", effect: "deny" }] },
  { id: "Sherlock", mode: "primary", permissions: [{ action: "edit", resource: "*", effect: "deny" }] },
  { id: "build", mode: "primary", permissions: [{ action: "edit", resource: "*", effect: "allow" }] },
]
/** The reviewer role the resolver picks for the fixture directory and settings. */
export const resolvedReviewer = (settings: Parameters<typeof resolveAgentRoles>[1] = {}) =>
  resolveAgentRoles(FIXTURE_AGENTS, settings).reviewer

export async function surfaceFixture() {
  const raw = new Map<string, unknown>()
  const storage = {
    get: async (key: string) => structuredClone(raw.get(key)),
    set: async (key: string, value: unknown) => {
      raw.set(key, structuredClone(value))
    },
    remove: async (key: string) => {
      raw.delete(key)
    },
  }
  let time = 100
  const now = () => time
  const store = createCheckoutStore(storage, now)
  const checkout = { canonicalDirectory: "/work/surface", checkoutId: "a".repeat(64) }
  const findings: ReviewFindingDraft[] = ["one", "two", "three"].map((title) => ({
    file: "file.ts",
    line: 1,
    severity: "High",
    title,
    type: "logic",
    context: "return input",
    problem: title,
    violation: "Validate input",
    proposedFix: "Check input",
  }))
  await store.appendReview(checkout, {
    id: "review-one",
    checkoutId: checkout.checkoutId,
    sourceSessionId: "parent",
    scope: { mode: "uncommitted", base: "HEAD" },
    sourceFingerprint: "captured-surface-fixture",
    capturedPatch: "diff --git a/file.ts b/file.ts\n--- a/file.ts\n+++ b/file.ts\n@@ -1 +1 @@\n-before\n+after\n",
    changedFiles: ["file.ts"],
    createdAt: time,
    expiresAt: time + MAX_RETENTION_MS,
    summary: { statement: "Three issues" },
    findings,
  })
  const sessions = memoryChatSession([
    { id: "parent", location: { directory: checkout.canonicalDirectory } },
    { id: "other", location: { directory: checkout.canonicalDirectory } },
  ])
  return { raw, storage, store, checkout, now, advance: () => ++time, sessions }
}
