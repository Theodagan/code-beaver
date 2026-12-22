import { Plugin } from "@opencode/plugin"
import path from "node:path"
import { appendFileSync, readFileSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { codeBeaverV2Rpc } from "../../../contract/code-beaver.mjs"
import { composeServer } from "../../main/server.ts"
import { createRequestQueue } from "../../main/request-queue.ts"
import { jsonHandlers } from "./json-rpc.ts"
import { registerReviewTools } from "./register-tools.ts"
import { registerRpcHandlers } from "./rpc-handlers.ts"
import {
  DaemonClient,
  ensureSharedDaemon,
  findDaemonBinary,
  sharedDaemonPath,
  createDaemonStorage,
  createCheckoutStore,
  createCompanion,
  createChatSession,
  type CompanionSession,
} from "../../main/daemon.ts"
import { addBundledSkills, PACKAGE_ROOT, PACKAGE_VERSION } from "./bundled.ts"
import { bundledAgents } from "./bundled-agents.ts"
import { createPlanHandoffs } from "./plan-handoffs.ts"
import { parseAgentOverrides, registerAgentPermissions, type AgentOverrides } from "./agent-permissions.ts"
import {
  applyAgentInstructions,
  applySharedInstruction,
  loadAgentInstructions,
  type AgentInstructionFiles,
} from "./agent-instructions"
import type { CheckoutSettings } from "../../contracts/review.ts"
import { withSettingsDefaults } from "../../main/effective-store"
import { connectDaemon } from "./connect-daemon"
export { applyReviewToolPermissions, applyAgentOverrides } from "./agent-permissions.ts"

/**
 * Plugin options from opencode.json that provide defaults for checkout settings.
 * These can be overridden per-checkout through the settings panel.
 */
export interface CodeBeaverPluginOptions extends Partial<CheckoutSettings> {
  /** List of agent IDs to exclude from tool grant permissions. */
  toolGrantExclude?: string[]
  /** Path to the daemon binary, or false to disable daemon mode. */
  daemon?: string | boolean
  /** Explicit daemon path override. */
  daemonPath?: string
  /** Private instruction files appended to each named native agent's effective prompt. */
  agentInstructions?: AgentInstructionFiles
  /**
   * Private per-agent extensions: permission rules appended after the agent's own rules (so they
   * win over its catch-alls) and instruction files appended to its prompt on every request.
   */
  agents?: AgentOverrides
}

/** `agentInstructions` and `agents.<id>.instructions` together, in that order. */
function instructionFiles(options: CodeBeaverPluginOptions | undefined, overrides: AgentOverrides) {
  const files: AgentInstructionFiles = { ...(options?.agentInstructions ?? {}) }
  for (const [id, entry] of Object.entries(overrides))
    if (entry.instructions?.length) files[id] = [...(files[id] ?? []), ...entry.instructions]
  return files
}

/** A host timestamp: epoch milliseconds, a Date, or an Effect DateTime. */
function epochMillis(value: unknown): number | undefined {
  if (typeof value === "number") return value
  if (value instanceof Date) return value.getTime()
  if (typeof value === "string") return Number.isNaN(Date.parse(value)) ? undefined : Date.parse(value)
  const millis = (value as { epochMillis?: unknown } | undefined)?.epochMillis
  return typeof millis === "number" ? millis : undefined
}

/** Opt-in trace for functional testing: CODE_BEAVER_DEBUG_LOG=/path/to/file (else stderr warnings only). */
function debugLog(message: string) {
  const file = process.env.CODE_BEAVER_DEBUG_LOG
  if (!file) return void console.warn(`code-beaver: ${message}`)
  try {
    appendFileSync(file, `${new Date().toISOString()} ${message}\n`)
  } catch {
    /* a debug log never breaks the plugin */
  }
}

export function createCodeBeaverV2Server() {
  return Plugin.define({
    // Preserve the host storage namespace so legacy inventory can be inspected,
    // blocked around writers, and reset only after a separate confirmation.
    id: "code-beaver",
    async setup(ctx) {
      const overrides = parseAgentOverrides(ctx.options?.agents)
      const instructions = await loadAgentInstructions(instructionFiles(ctx.options, overrides), ctx.location.directory)
      // Resolve the backend before registering hooks. A failed shared-daemon startup
      // must not register a half-initialized plugin or create a separate findings pool.
      // Keep the shared daemon at least at this release (an npm install carries no binary); a
      // configured daemon path or standalone storage means the person manages it.
      const options = ctx.options ?? {}
      if (options.daemon !== false && !options.daemonPath && typeof options.daemon !== "string") {
        const { quiet, message } = await ensureSharedDaemon({ version: PACKAGE_VERSION, target: sharedDaemonPath() })
        if (!quiet || process.env.CODE_BEAVER_DEBUG_LOG) debugLog(`setup: ${message}`)
      }
      const daemon = await connectDaemon(options, findDaemonBinary, (binary) => new DaemonClient(binary))
      const queue = createRequestQueue()
      let emitChanged = async (_sessionID: string): Promise<unknown> => undefined
      const changed = (sessionID: string) => emitChanged(sessionID).catch(() => undefined)
      // Plan dispatch (send-plan-dispatch.ts) delivers its packet through this: kept in the
      // plugin's own storage and spliced after its visible dispatch line in every model request of
      // that session (each agent step, later turns, compaction), never posted as chat content.
      const planHandoffs = createPlanHandoffs(ctx.storage as never)
      const planContextHook = await ctx.session.hook("context", async (event) => {
        await planHandoffs.apply(event).catch((error) => debugLog(`plan hand-off: ${error}`))
      })
      const planCompactionHook = await ctx.session.hook("compaction", async (event) => {
        await planHandoffs.apply(event).catch((error) => debugLog(`plan hand-off: ${error}`))
      })
      const storage = daemon ? createDaemonStorage(daemon, ctx.storage as never) : ctx.storage
      const pluginOptions: CodeBeaverPluginOptions = ctx.options ?? {}
      const {
        checkouts,
        findings,
        dispatch,
        patches,
        defer,
        reports,
        reviews,
        maintenance,
        checks,
        history,
        explainer,
      } = composeServer(
        ctx,
        undefined,
        changed,
        queue,
        (sessionID, handoff) => planHandoffs.remember(sessionID, { ...handoff, at: Date.now() }),
        storage,
        pluginOptions,
      )
      const checkout = await checkouts.resolve(ctx.location.directory)
      // Tasks cannot outlive the process that ran them: settle what a previous process left open.
      await queue.run("control", () => dispatch.recover(checkout)).catch(() => undefined)
      // The instance belongs to one canonical checkout; findings are further scoped by branch.
      const assertSession = async (sessionID: string) => {
        const session = await ctx.session.get({ sessionID })
        if (
          !session.location?.directory ||
          (await checkouts.resolve(session.location.directory)).canonicalDirectory !== checkout.canonicalDirectory
        ) {
          throw new Error("Foreign checkout session is not authorized by this Code Beaver instance")
        }
        return checkouts.resolve(checkout.canonicalDirectory)
      }
      const endReview = (sessionID: string, endedAt: number, reason: string) =>
        assertSession(sessionID)
          .then((scoped) => reviews.endActive(scoped, sessionID, endedAt, reason))
          .catch(() => [] as string[])
      // Self-heal for a missed event: the host records how the session's last turn ended.
      const reconcile = async (sessionID: string) => {
        const session = await ctx.session.get({ sessionID }).catch(() => undefined)
        const idle = epochMillis((session?.time as { idle?: unknown } | undefined)?.idle)
        if (session?.outcome === "interrupted" || session?.outcome === "failed")
          if (idle !== undefined)
            await endReview(sessionID, idle, session.outcome === "failed" ? "failed" : "was stopped")
      }
      const services = {
        findings,
        checks,
        history,
        dispatch,
        patches,
        defer,
        explainer,
        reports,
        reviews,
        maintenance,
        assertSession,
        changed,
        reconcile,
        queue,
      }
      const rpc = await ctx.rpc.register(codeBeaverV2Rpc, jsonHandlers(registerRpcHandlers(ctx, services)))
      emitChanged = async (sessionID) =>
        rpc.events.emit("state.changed", {
          sessionID,
          checkoutId: (await checkouts.resolve(checkout.canonicalDirectory)).checkoutId,
        })
      const tools = await registerReviewTools(ctx, services)
      const skills = await ctx.skill.transform((editor) => {
        addBundledSkills(editor as never)
      })
      // Another writer (Orca, an agent's CLI) changed this checkout: refresh the TUI.
      const offDaemonEvents = daemon?.on((event) => {
        if (event.method !== "state.changed") return
        const id = (event.params as { checkoutId?: string } | undefined)?.checkoutId
        void checkouts.resolve(checkout.canonicalDirectory).then((current) => {
          if (current.checkoutId === id) void changed("checkout")
        })
      })
      const companion = daemon
        ? createCompanion({
            daemon,
            checkout: () => checkouts.resolve(checkout.canonicalDirectory),
            // Same storage and the same process-wide per-checkout lock as the services' store.
            store: withSettingsDefaults(createCheckoutStore(storage as never), pluginOptions),
            chat: createChatSession(ctx as never),
            version: "code-beaver-opencode",
            changed: () => changed("checkout"),
            log: (message) => debugLog(`companion: ${message}`),
            host: {
              async createSession({ title, agent, model, directory }) {
                const created = (await ctx.session.create({
                  title,
                  agent,
                  ...(model
                    ? {
                        model: {
                          providerID: model.providerID,
                          id: model.modelID,
                          ...(model.variant ? { variant: model.variant } : {}),
                        },
                      }
                    : {}),
                  location: { directory },
                } as never)) as { id?: string; data?: { id?: string } }
                const id = created?.id ?? created?.data?.id
                if (!id) throw new Error("opencode did not return the new session's id")
                return id
              },
              async listSessions(directory): Promise<CompanionSession[]> {
                const listed = (await ctx.session.list({ directory, limit: 20, order: "desc" } as never)) as {
                  data?: { id: string; title?: string; agent?: string; time?: { updated?: number; created?: number } }[]
                }
                const active = await (ctx.session as unknown as { active?: () => Promise<unknown> })
                  .active?.()
                  .catch(() => undefined)
                const busy = new Set(
                  (Array.isArray(active)
                    ? active
                    : Array.isArray((active as { data?: unknown[] })?.data)
                      ? (active as { data: unknown[] }).data
                      : []
                  )
                    .map((entry) =>
                      typeof entry === "string"
                        ? entry
                        : ((entry as { id?: string; sessionID?: string })?.sessionID ?? (entry as { id?: string })?.id),
                    )
                    .filter(Boolean),
                )
                return (listed?.data ?? []).map((session) => ({
                  id: session.id,
                  ...(session.title ? { title: session.title } : {}),
                  ...(session.agent ? { agent: String(session.agent) } : {}),
                  busy: busy.has(session.id),
                  ...((session.time?.updated ?? session.time?.created)
                    ? { updatedAt: session.time?.updated ?? session.time?.created }
                    : {}),
                }))
              },
              async agents() {
                const listed = (await ctx.agent.list()) as unknown as
                  | { data?: { id: string; mode?: string; hidden?: boolean }[] }
                  | { id: string; mode?: string; hidden?: boolean }[]
                const all = Array.isArray(listed) ? listed : (listed?.data ?? [])
                return all
                  .filter((agent) => !agent.hidden && ["primary", "all"].includes(agent.mode ?? ""))
                  .map((agent) => String(agent.id))
              },
            },
          })
        : undefined
      await companion?.start()
      debugLog(
        `setup: daemon ${daemon ? "connected" : "unavailable (opencode storage)"}; companion ${JSON.stringify(companion?.status() ?? null)}`,
      )
      const exclude = Array.isArray(ctx.options?.toolGrantExclude)
        ? ctx.options.toolGrantExclude.filter((id): id is string => typeof id === "string")
        : []
      // Sherlock, debug and hound come from this package, so they follow the plugin's version.
      const agentRules = await registerAgentPermissions(ctx as never, { exclude, overrides, bundled: bundledAgents() }, (error) =>
        debugLog(`agent permissions: ${error.message}`),
      )
      const resolution = readFileSync(path.join(PACKAGE_ROOT, "instructions", "code-beaver-resolution.md"), "utf8")
      const privateContext = await ctx.session.hook("context", (event) => {
        applySharedInstruction(event, resolution)
        applyAgentInstructions(event, instructions)
      })

      const abort = new AbortController()
      const events = (async () => {
        try {
          for await (const event of ctx.event.subscribe({ signal: abort.signal })) {
            if (!event.type.startsWith("session.")) continue
            companion?.sessionsChanged()
            if (event.location?.directory && event.location.directory !== ctx.location.directory) {
              const relative = path.relative(checkout.canonicalDirectory, event.location.directory)
              if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue
            }
            // Reviews and dispatches run in the user's session and settle on publication or
            // cancellation; execution ends only refresh the UI (for example child task state).
            if (!event.type.startsWith("session.execution.")) continue
            const sessionID = (event.data as { sessionID?: string } | undefined)?.sessionID
            if (!sessionID) continue
            await queue.run("normal", async () => {
              const ended = event.type === "session.execution.interrupted" || event.type === "session.execution.failed"
              const reason = (event.data as { reason?: string } | undefined)?.reason
              // A superseding prompt replaces the turn rather than stopping the review.
              if (ended && reason !== "superseded")
                await endReview(
                  sessionID,
                  Date.now(),
                  event.type === "session.execution.failed" ? "failed" : "was stopped",
                )
            })
            await changed(sessionID)
          }
        } catch {
          /* Abort/stream disconnect: the periodic reconciler owns recovery. */
        }
      })()
      const stopSweeper = maintenance.startSweeper(
        checkout,
        () => changed("checkout"),
        async () => undefined,
      )
      return async () => {
        companion?.dispose()
        offDaemonEvents?.()
        daemon?.close()
        await skills.dispose()
        stopSweeper()
        abort.abort()
        await events
        await agentRules.dispose()
        await privateContext.dispose()
        await tools.dispose()
        await planContextHook.dispose()
        await planCompactionHook.dispose()
        await rpc.dispose()
      }
    },
  })
}

export default createCodeBeaverV2Server()
