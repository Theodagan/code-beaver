// Companion mode: this plugin also runs the reviews people start from Orca.
//
//   companion = inOrca && orcaEnabled && daemonConnected
//   inOrca      = this process has Orca's environment, or Orca registered this checkout as a workspace
//   orcaEnabled = Orca's Code Beaver worker is registered with the daemon (it runs only while enabled)
//
// Recomputed on every daemon (re)connection and every `hosts.changed`; no polling. Entering is
// immediate and catches up with queued requests; leaving waits a grace period so an Orca worker
// restart does not flap the mode. A claimed review always finishes: the tools work in both modes.
//
// Running an Orca review reuses the plugin's own review flow: claim it in the daemon (the only
// atomic step), start or pick the session, report the launch, rebind the request to that session
// (so code_beaver_review_source / _publish accept it), and queue the plugin's own reviewer prompt.
import { realpathSync } from "node:fs"
import type { ReviewRequest } from "../contracts/review"
import type { DaemonClient, DaemonEvent } from "../adapters/driven/daemon/daemon-client.ts"
import type { CheckoutContext, ReviewStore } from "../modules/findings/api.ts"
import { reviewPrompt, type ChatSession } from "../modules/reviews/api.ts"

export const ORCA_ENV_KEYS = ["ORCA_APP_VERSION", "ORCA_USER_DATA_PATH", "ORCA_CLI_COMMAND"] as const
export const LEAVE_GRACE_MS = 10_000

type HostEntry = {
  host?: string
  connection?: string
  workspaces?: string[]
  companion?: boolean
  directories?: string[]
  version?: string
}

/** A queued request as the daemon returns it (extra fields flattened). */
type DaemonRequest = ReviewRequest & { agent?: string; model?: string; intoSession?: string; name?: string; focus?: string }

export type CompanionReason =
  | "connected-and-registered"
  | "daemon-unavailable"
  | "not-in-orca"
  | "orca-plugin-not-enabled"

export type CompanionStatus = { companion: boolean; reason: CompanionReason; orcaVersion?: string }


const within = (directory: string, root: string) => directory === root || directory.startsWith(`${root}/`)
/** Hosts report paths as they know them (`/tmp/x` vs `/private/tmp/x`): compare real paths. */
export function canonical(directory: string): string {
  try {
    return realpathSync(directory)
  } catch {
    return directory
  }
}

/** The formula, separate so it is tested over every input combination. */
export function companionStatus(input: {
  connected: boolean
  processInOrca: boolean
  directory: string
  hosts: readonly HostEntry[]
}): CompanionStatus {
  const orca = input.hosts.filter((host) => host.host === "orca")
  if (!input.connected) return { companion: false, reason: "daemon-unavailable" }
  if (orca.length === 0) return { companion: false, reason: "orca-plugin-not-enabled" }
  const registered = orca.some((host) => (host.workspaces ?? []).some((root) => within(input.directory, root)))
  if (!input.processInOrca && !registered) return { companion: false, reason: "not-in-orca" }
  return { companion: true, reason: "connected-and-registered", orcaVersion: orca[0]?.version }
}

export type ModelRef = { providerID: string; modelID: string; variant?: string }
/** `provider/model#variant` → a model reference; undefined for "agent default". */
export function parseModelRef(value: string | undefined): ModelRef | undefined {
  const text = value?.trim()
  if (!text) return undefined
  const [ref, variant] = text.split("#", 2)
  const slash = ref!.indexOf("/")
  if (slash <= 0 || slash === ref!.length - 1) throw new Error(`Model must be provider/model, not ${text}`)
  return { providerID: ref!.slice(0, slash), modelID: ref!.slice(slash + 1), ...(variant ? { variant } : {}) }
}

export interface CompanionSession {
  id: string
  title?: string
  agent?: string
  busy: boolean
  updatedAt?: number
}

export interface CompanionHost {
  /** Creates a top-level session in the checkout; returns its id. */
  createSession(input: { title: string; agent: string; model?: ModelRef; directory: string }): Promise<string>
  /** This checkout's recent sessions, newest first. */
  listSessions(directory: string): Promise<CompanionSession[]>
  /** Agent ids opencode can run as primary agents. */
  agents(): Promise<string[]>
}

export function createCompanion(deps: {
  daemon: Pick<DaemonClient, "call" | "on" | "onConnection" | "connected">
  checkout: () => Promise<CheckoutContext>
  store: ReviewStore
  chat: ChatSession
  host: CompanionHost
  version: string
  processInOrca?: boolean
  changed?: () => unknown
  log?: (message: string) => void
  graceMs?: number
  now?: () => number
}) {
  const grace = deps.graceMs ?? LEAVE_GRACE_MS
  const log = deps.log ?? (() => undefined)
  const processInOrca = deps.processInOrca ?? ORCA_ENV_KEYS.some((key) => !!process.env[key])
  let status: CompanionStatus = { companion: false, reason: "daemon-unavailable" }
  let leaving: ReturnType<typeof setTimeout> | undefined
  let registered = false
  /** The registration in flight: updates wait for it (its own hosts.changed can arrive first). */
  let registering: Promise<void> | null = null
  const inFlight = new Set<string>()
  let directory = ""

  function register(): Promise<void> {
    registering = (async () => {
      const checkout = await deps.checkout()
      directory = checkout.canonicalDirectory
      const agents = await deps.host.agents().catch(() => [] as string[])
      const sessions = await deps.host.listSessions(directory).catch(() => [])
      await deps.daemon.call("host.register", {
        host: "opencode",
        version: deps.version,
        // The current mode, not the one at the start: hosts.changed may have changed it meanwhile.
        companion: status.companion,
        directories: [directory],
        agents,
        sessions,
      })
      registered = true
      // A mode reached while registering is sent now.
      if (status.companion) await deps.daemon.call("host.update", { companion: true }).catch(() => undefined)
    })().finally(() => {
      registering = null
    })
    return registering
  }

  async function update(fields: Record<string, unknown>) {
    if (registering) await registering.catch(() => undefined)
    if (!registered) return
    await deps.daemon.call("host.update", fields).catch((error) => log(`host.update failed: ${String(error)}`))
  }

  function apply(next: CompanionStatus) {
    const was = status.companion
    if (next.companion) {
      clearTimeout(leaving)
      leaving = undefined
      status = next
      if (!was) void enter()
      return
    }
    if (!was) {
      status = next
      return
    }
    // Leaving: immediately when the daemon is gone (nothing can be claimed), else after a grace.
    if (next.reason === "daemon-unavailable") {
      status = next
      registered = false
      void deps.changed?.()
      return
    }
    if (leaving) return
    leaving = setTimeout(() => {
      leaving = undefined
      status = next
      void update({ companion: false })
      void deps.changed?.()
    }, grace)
    leaving.unref?.()
  }

  async function evaluate(hosts?: HostEntry[]) {
    const list = hosts ?? (await deps.daemon.call<{ hosts: HostEntry[] }>("hosts.list").then((r) => r.hosts).catch(() => []))
    const hostsSeen = list.map((host) => ({ ...host, workspaces: (host.workspaces ?? []).map(canonical) }))
    apply(companionStatus({ connected: deps.daemon.connected, processInOrca, directory, hosts: hostsSeen }))
  }

  async function enter() {
    await update({ companion: true })
    void deps.changed?.()
    const pending = await deps.daemon
      .call<{ requests: DaemonRequest[] }>("review.pending", { directory, host: "opencode" })
      .catch(() => ({ requests: [] as DaemonRequest[] }))
    for (const request of pending.requests) await claim(request.id)
  }

  /** Claims an Orca review and starts it. Never relaunches: a failure is reported once. */
  async function claim(requestId: string) {
    if (!status.companion || inFlight.has(requestId)) return
    inFlight.add(requestId)
    try {
      let request: DaemonRequest
      try {
        request = await deps.daemon.call<DaemonRequest>("review.claim", { directory, requestId })
      } catch (error) {
        log(`claim ${requestId} refused: ${String(error)}`) // another companion won, or it was cancelled
        return
      }
      await run(request)
    } finally {
      inFlight.delete(requestId)
    }
  }

  async function run(request: DaemonRequest) {
    const checkout = await deps.checkout()
    const available = await deps.host.agents().catch(() => [] as string[])
    const state = await deps.store.get(checkout)
    const agent =
      [request.agent, state.settings.reviewerId, "Sherlock"].find(
        (id): id is string => !!id && available.includes(id),
      ) ?? ""
    let sessionID = ""
    try {
      if (!agent) throw new Error(`No reviewer agent available (asked for ${request.agent ?? "the configured reviewer"})`)
      const model = parseModelRef(request.model)
      if (request.intoSession) {
        const sessions = await deps.host.listSessions(directory)
        const target = sessions.find((session) => session.id === request.intoSession)
        if (!target) throw new Error("The chosen opencode session is gone")
        if (target.busy) throw new Error("The chosen opencode session is busy")
        sessionID = target.id
        await deps.chat.switchAgent({ sessionID, agent })
        if (model) await deps.chat.switchModel({ sessionID, model })
      } else {
        sessionID = await deps.host.createSession({
          title: `Review · ${request.name ?? "Code Beaver"}`,
          agent,
          model,
          directory,
        })
      }
      await deps.daemon.call("review.launched", { directory, requestId: request.id, agent, hostSessionId: sessionID })
      // The plugin's tools accept a request only from its own session: adopt it there.
      await deps.store.updateReviewRequest(checkout, request.id, (saved) => {
        const record = saved as ReviewRequest & { requestedBy?: string }
        if (record.sessionId !== sessionID) record.requestedBy = record.sessionId
        record.sessionId = sessionID
      })
      await deps.chat.prompt({
        sessionID,
        id: `msg_review_${request.id.slice(-24)}`,
        delivery: "queue",
        text: reviewPrompt({
          requestID: request.id,
          scope: request.scope,
          instructions: request.focus,
          snapshot: request.snapshot,
        }),
        metadata: { codeBeaverReview: { requestID: request.id } },
      })
      void deps.changed?.()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      log(`review ${request.id} did not start: ${message}`)
      await deps.daemon
        .call("review.launched", { directory, requestId: request.id, agent: agent || "opencode", error: message, ...(sessionID ? { hostSessionId: sessionID } : {}) })
        .catch(() => undefined)
    }
  }

  let sessionsTimer: ReturnType<typeof setTimeout> | undefined
  /** Session and agent changes are coalesced into one `host.update` per second. (opencode loads
   *  agents from its config after plugins start, so the list is re-read here, not only at start.) */
  function sessionsChanged() {
    if (!registered || sessionsTimer) return
    sessionsTimer = setTimeout(async () => {
      sessionsTimer = undefined
      await update({
        sessions: await deps.host.listSessions(directory).catch(() => []),
        agents: await deps.host.agents().catch(() => []),
      })
    }, 1000)
    sessionsTimer.unref?.()
  }
  const agentRefreshes = [2000, 8000].map((delay) => {
    const timer = setTimeout(() => sessionsChanged(), delay)
    timer.unref?.()
    return timer
  })

  function onEvent(event: DaemonEvent) {
    if (event.method === "hosts.changed") {
      void evaluate((event.params as { hosts?: HostEntry[] })?.hosts ?? [])
      return
    }
    if (event.method === "review.queued") {
      const params = event.params as { requestId?: string; host?: string; directory?: string }
      if (params.host !== "opencode" || !params.requestId || !status.companion) return
      const from = params.directory ? canonical(params.directory) : ""
      if (from && !within(from, directory) && !within(directory, from)) return
      void claim(params.requestId)
    }
  }

  async function onConnection(connected: boolean) {
    if (!connected) {
      registered = false
      apply({ companion: false, reason: "daemon-unavailable" })
      return
    }
    try {
      await register()
      await evaluate()
    } catch (error) {
      log(`companion registration failed: ${String(error)}`)
    }
  }

  const offEvent = deps.daemon.on(onEvent)
  const offConnection = deps.daemon.onConnection((connected) => void onConnection(connected))

  return {
    /** Call once the daemon connection exists (onConnection only hears later changes). */
    async start() {
      if (deps.daemon.connected) await onConnection(true)
    },
    status: () => status,
    sessionsChanged,
    evaluate,
    claim,
    dispose() {
      offEvent()
      offConnection()
      clearTimeout(leaving)
      clearTimeout(sessionsTimer)
      agentRefreshes.forEach(clearTimeout)
    },
  }
}

export type Companion = ReturnType<typeof createCompanion>
