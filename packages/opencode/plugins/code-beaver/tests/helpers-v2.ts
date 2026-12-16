import type { Plugin } from "@opencode/plugin"
import type { ReviewFindingDraft } from "../src/contracts/review"
import {
  createCheckoutStore,
  MAX_RETENTION_MS,
  type JsonStorage,
} from "../src/modules/findings/adapters/driven/checkout-store.adapter"

export class MemoryStorage implements JsonStorage {
  values = new Map<string, unknown>()
  async get(key: string) {
    return structuredClone(this.values.get(key))
  }
  async set(key: string, value: unknown) {
    this.values.set(key, structuredClone(value))
  }
  async remove(key: string) {
    this.values.delete(key)
  }
  async scan({ prefix, after }: { prefix: string; after?: string }) {
    return {
      entries: [...this.values]
        .filter(([key]) => key.startsWith(prefix) && (!after || key > after))
        .map(([key, value]) => ({ key, value })),
    }
  }
}

export const checkout = { checkoutId: "a".repeat(64), canonicalDirectory: "/work/checkout" }
export const draft: ReviewFindingDraft = {
  file: "file.txt",
  line: 1,
  severity: "High",
  title: "Incorrect branch",
  type: "bug",
  context: "before",
  problem: "Wrong output",
  violation: "Required output",
  proposedFix: "Use after",
}
export const diff = "diff --git a/file.txt b/file.txt\n--- a/file.txt\n+++ b/file.txt\n@@ -1 +1 @@\n-before\n+after\n"

export async function seed(storage: MemoryStorage, directory = checkout.canonicalDirectory, at = 100) {
  const context = { ...checkout, canonicalDirectory: directory }
  const store = createCheckoutStore(storage, () => at)
  await store.appendReview(context, {
    id: "review-1",
    checkoutId: context.checkoutId,
    sourceSessionId: "parent",
    scope: { mode: "working-tree", base: "HEAD" },
    sourceFingerprint: "source-fingerprint",
    capturedPatch: diff,
    changedFiles: ["file.txt"],
    createdAt: at,
    expiresAt: at + MAX_RETENTION_MS,
    summary: { statement: "Review" },
    findings: [{ ...draft, patch: { diff, sourceReviewId: "review-1", createdAt: at } }],
  })
  return { store, context }
}

export function fakeHost(directory = checkout.canonicalDirectory, storage = new MemoryStorage()) {
  const sessions = new Map<string, any>([["parent", { id: "parent", agent: "Sherlock", location: { directory } }]])
  const prompts: any[] = []
  /** Every host `session.create` call; Code Beaver must never make one. */
  const created: any[] = []
  const switches: { sessionID: string; agent: string }[] = []
  const modelSwitches: { sessionID: string; model: unknown }[] = []
  const synthetic: { sessionID: string; text: string }[] = []
  const agents = [
    {
      id: "Sherlock",
      name: "Sherlock",
      mode: "primary",
      permissions: [{ action: "edit", resource: "*", effect: "deny" }],
    },
    { id: "build", name: "Build", mode: "primary", permissions: [{ action: "edit", resource: "*", effect: "allow" }] },
    { id: "plan", name: "Plan", mode: "primary", permissions: [{ action: "edit", resource: "*", effect: "deny" }] },
    {
      id: "plan",
      name: "Plan",
      mode: "primary",
      permissions: [{ action: "edit", resource: "*", effect: "deny" }],
    },
  ]
  const host = {
    storage,
    location: { directory },
    agent: { list: async () => ({ data: agents }) },
    session: {
      create: async (input: any) => {
        created.push(input)
        // SDK shape wraps fields in `id`; keep the recorded key a session id.
        const wrapped = typeof input?.id === "object" && input.id !== null
        const sessionID = wrapped
          ? (input.id.id ?? `check-child-${created.length}`)
          : (input.id ?? `check-child-${created.length}`)
        const session = { ...(wrapped ? input.id : input), id: sessionID }
        sessions.set(sessionID, session)
        return structuredClone(session)
      },
      get: async ({ sessionID }: { sessionID: string }) => {
        if (!sessions.has(sessionID)) throw Object.assign(new Error("missing"), { status: 404 })
        return structuredClone(sessions.get(sessionID))
      },
      update: async ({ sessionID, ...input }: any) => {
        Object.assign(sessions.get(sessionID), input)
      },
      prompt: async (input: any) => {
        prompts.push(input)
        return { id: input.id }
      },
      interrupt: async ({ sessionID }: { sessionID: string }) => {
        sessions.get(sessionID).outcome = "interrupted"
      },
      wait: async () => {},
      switchAgent: async ({ sessionID, agent }: { sessionID: string; agent: string }) => {
        if (!sessions.has(sessionID)) throw Object.assign(new Error("missing"), { status: 404 })
        switches.push({ sessionID, agent })
        sessions.get(sessionID).agent = agent
      },
      switchModel: async ({ sessionID, model }: { sessionID: string; model: unknown }) => {
        if (!sessions.has(sessionID)) throw Object.assign(new Error("missing"), { status: 404 })
        modelSwitches.push({ sessionID, model })
        sessions.get(sessionID).model = model
      },
      synthetic: async (input: { sessionID: string; text: string }) => {
        if (!sessions.has(input.sessionID)) throw Object.assign(new Error("missing"), { status: 404 })
        synthetic.push(input)
      },
    },
  }
  return {
    host: host as unknown as Plugin.Context,
    storage,
    sessions,
    prompts,
    created,
    switches,
    modelSwitches,
    synthetic,
  }
}
