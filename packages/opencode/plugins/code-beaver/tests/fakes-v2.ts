// In-memory doubles for Code Beaver driven ports. Each one passes the same port
// contract as its production adapter (see port-contracts-v2.test.ts).
import type {
  GitRef,
  ReviewFinding,
  ReviewPublication,
  ReviewRequest,
} from "../src/contracts/review"
import {
  MAX_RETENTION_MS,
  findingIdentity,
  type CheckoutContext,
  type CheckoutState,
  type ReviewStore,
} from "../src/modules/findings/api"
import type { ChatSession, ChatSessionInfo, RefCatalog } from "../src/modules/reviews/api"

const emptyState = (checkout: CheckoutContext, epoch = 0): CheckoutState => ({
  schema: "code-beaver.checkout/v2",
  checkoutId: checkout.checkoutId,
  canonicalDirectory: checkout.canonicalDirectory,
  revision: 0,
  nextFindingNumber: 1,
  reviews: [],
  reviewRequests: [],
  settings: {},
  findings: [],
  dispatches: [],
  patchAttempts: [],
  browserReviews: [],
  deferredRequests: [],
  artifacts: [],
  epoch,
})

/** A minimal ReviewStore: no retention sweep, no source checks, same observable contract. */
export function memoryReviewStore(): ReviewStore {
  const states = new Map<string, CheckoutState>()
  const load = (checkout: CheckoutContext) => structuredClone(states.get(checkout.checkoutId) ?? emptyState(checkout))
  const store: ReviewStore = {
    async get(checkout) {
      return load(checkout)
    },
    async mutate(checkout, expectedRevision, update) {
      const state = load(checkout)
      if (expectedRevision !== undefined && expectedRevision !== state.revision)
        throw new Error("Findings changed; refresh and try again.")
      const before = JSON.stringify(state)
      const result = await update(state)
      if (before !== JSON.stringify(state)) {
        state.revision += 1
        states.set(checkout.checkoutId, structuredClone(state))
      }
      return { state, result }
    },
    async purge(checkout, confirmed) {
      if (!confirmed) throw new Error("Explicit purge confirmation is required")
      states.set(checkout.checkoutId, emptyState(checkout, (load(checkout).epoch ?? 0) + 1))
    },
    async appendReview(checkout, publication: ReviewPublication) {
      if (publication.checkoutId !== checkout.checkoutId) throw new Error("Review belongs to another checkout")
      if (publication.expiresAt !== publication.createdAt + MAX_RETENTION_MS)
        throw new Error("Review retention must be exactly 30 days from creation")
      const { state, result } = await store.mutate(checkout, undefined, (current) => {
        const existing = current.reviews.find((review) => review.id === publication.id)
        if (existing) return existing.summary.findingIds
        const ids = publication.findings.map((incoming) => {
          let finding = current.findings.find((item) => findingIdentity(item) === findingIdentity(incoming))
          if (!finding) {
            finding = {
              ...structuredClone(incoming),
              id: `CB-${String(current.nextFindingNumber++).padStart(4, "0")}`,
              state: "open",
              fixChoice: "recommended",
              version: 1,
              createdAt: publication.createdAt,
              history: [{ state: "open", actor: "review", reason: "Reported", at: publication.createdAt }],
              occurrences: [],
            } as ReviewFinding
            current.findings.push(finding)
          }
          finding.occurrences.push({
            reviewId: publication.id,
            sessionId: publication.sourceSessionId,
            at: publication.createdAt,
            sourceFingerprint: publication.sourceFingerprint,
          })
          return finding.id
        })
        current.reviews.push({
          ...publication,
          summary: { ...publication.summary, counts: { High: 0, Medium: 0, Low: 0 }, findingIds: ids },
          ...(publication.testingAdvice ? { testingAdvice: [...publication.testingAdvice] } : {}),
          findings: current.findings.filter((finding) => ids.includes(finding.id)),
        })
        return ids
      })
      return { state, ids: result }
    },
    async reserveReviewRequest(checkout, request: ReviewRequest) {
      if (request.status !== "uncertain")
        throw new Error("Review requests must be reserved in an uncertain state before launch")
      const { state, result } = await store.mutate(checkout, undefined, (current) => {
        const existing = current.reviewRequests.find((item) => item.id === request.id)
        if (existing) return { request: existing, created: false }
        const pending = current.reviewRequests.find(
          (item) => item.sessionId === request.sessionId && ["queued", "running", "uncertain"].includes(item.status),
        )
        if (pending) return { request: pending, created: false }
        current.reviewRequests.push(structuredClone(request))
        return { request, created: true }
      })
      return { state, ...result }
    },
    async updateReviewRequest(checkout, requestId, update) {
      const { state } = await store.mutate(checkout, undefined, (current) => {
        const request = current.reviewRequests.find((item) => item.id === requestId)
        if (!request) throw new Error("Review request receipt expired or unavailable")
        update(request)
      })
      return state
    },
  }
  return store
}

/** An in-memory ChatSession; missing sessions reject like the host (`status: 404`). */
export function memoryChatSession(seed: ChatSessionInfo[] = []) {
  const sessions = new Map(seed.map((session) => [session.id, structuredClone(session)]))
  const prompts: unknown[] = []
  const transcript: { sessionID: string; text: string }[] = []
  const missing = () => Object.assign(new Error("missing"), { status: 404 })
  const require = (sessionID: string) => {
    const session = sessions.get(sessionID)
    if (!session) throw missing()
    return session
  }
  const chat: ChatSession = {
    async prompt(input) {
      require(input.sessionID)
      prompts.push(structuredClone(input))
      return { id: input.id }
    },
    async get({ sessionID }) {
      return structuredClone(require(sessionID))
    },
    async interrupt({ sessionID }) {
      require(sessionID).outcome = "interrupted"
    },
    async wait({ sessionID }) {
      require(sessionID)
    },
    async switchAgent({ sessionID, agent }) {
      require(sessionID).agent = agent
    },
    async synthetic(input) {
      require(input.sessionID)
      transcript.push({ ...input })
    },
  }
  return { chat, prompts, transcript }
}

/**
 * An in-memory CheckSession: launches create child sessions with agent + parent
 * linkage, and every prompt targets the child (parent stays prompt-free).
 */
export function memoryCheckSession(seed: { id: string; agent?: string; location?: { directory?: string } }[] = []) {
  const sessions = new Map<string, { id: string; agent?: string; location?: { directory?: string }; outcome?: string }>(
    seed.map((session) => [session.id, structuredClone(session)]),
  )
  const prompts: { sessionID: string; id: string; delivery: string; text: string }[] = []
  const transcript: { sessionID: string; text: string }[] = []
  const created: { parentID?: string; agent?: string; title?: string }[] = []
  const require = (sessionID: string) => {
    const session = sessions.get(sessionID)
    if (!session) throw Object.assign(new Error("missing"), { status: 404 })
    return session
  }
  let launchReason: string | undefined
  let next = 1
  const chat = {
    async launch(input: { parentSessionID: string; agent: string; location: { directory: string } }) {
      if (launchReason) return { reason: launchReason }
      const childSessionID = `check-child-${next++}`
      sessions.set(childSessionID, {
        id: childSessionID,
        agent: input.agent,
        location: input.location,
      })
      created.push({ parentID: input.parentSessionID, agent: input.agent, title: childSessionID })
      return { childSessionID }
    },
    async prompt(input: { sessionID: string; id: string; delivery: "queue"; text: string }) {
      require(input.sessionID)
      prompts.push(structuredClone(input))
      return { id: input.id }
    },
    async get({ sessionID }: { sessionID: string }) {
      return structuredClone(require(sessionID))
    },
    async interrupt({ sessionID }: { sessionID: string }) {
      require(sessionID).outcome = "interrupted"
    },
    async describe(sessionID: string) {
      const session = sessions.get(sessionID)
      return session ? { outcome: session.outcome } : undefined
    },
    async synthetic(input: { sessionID: string; text: string }) {
      require(input.sessionID)
      transcript.push({ ...input })
    },
  }
  return {
    chat,
    prompts,
    transcript,
    created,
    failLaunch(reason: string | undefined) {
      launchReason = reason
    },
    has(id: string) {
      return sessions.has(id)
    },
  }
}

/** An in-memory RefCatalog double. */
export function memoryRefCatalog(seed: Record<string, GitRef[]> = {}): RefCatalog {
  return {
    async list(directory) {
      if (!(directory in seed)) throw new Error("Git could not list branches and tags")
      return structuredClone(seed[directory]!)
    },
  }
}
