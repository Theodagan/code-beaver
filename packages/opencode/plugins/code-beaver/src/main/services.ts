// Wiring helpers: one application service with its production driven adapters.
// The composition root (./server.ts) and the tests use these; nothing else may.
import type { Plugin } from "@opencode/plugin"
import { createDeferService, createFindingsService } from "../modules/findings/api.ts"
import { createCheckoutStore, type JsonStorage } from "../modules/findings/adapters/driven/checkout-store.adapter.ts"
import { createCheckoutResolver } from "../modules/findings/adapters/driven/checkout-resolver.adapter.ts"
import { createDeferredIssueWriter } from "../modules/findings/adapters/driven/deferred-issue-writer.adapter.ts"
import { createReviewService } from "../modules/reviews/api.ts"
import { createAgentDirectory } from "../modules/reviews/adapters/driven/agent-directory.adapter.ts"
import { createChatSession } from "../modules/reviews/adapters/driven/chat-session.adapter.ts"
import { createCheckSession } from "../modules/findings/adapters/driven/check-session.adapter.ts"
import { createReviewSourceAdapter } from "../modules/reviews/adapters/driven/review-source.adapter.ts"
import { createRefCatalog } from "../modules/reviews/adapters/driven/ref-catalog.adapter.ts"
import { createDispatchService, resolveAgentRoles, type Enqueue, type PlanChannel } from "../modules/dispatch/api.ts"
import { createTaskRunner } from "../modules/dispatch/adapters/driven/task-runner.adapter.ts"
import { createModelCatalog } from "../modules/dispatch/adapters/driven/model-catalog.adapter.ts"
import { createOrcaTasks } from "../modules/dispatch/adapters/driven/orca-tasks.adapter.ts"
import { createReportExportService } from "../modules/presentations/application/report-export-service.ts"
import { createOwnedArtifacts } from "../modules/presentations/adapters/driven/owned-artifacts.adapter.ts"
import { createReportExporter } from "../modules/presentations/adapters/driven/report-exporter.adapter.ts"
import { createPatchService } from "../modules/patches/api.ts"
import { createExactPatchApplier } from "../modules/patches/adapters/driven/exact-patch.adapter.ts"
import { createMaintenanceService } from "../modules/maintenance/api.ts"
import { createLegacyStorage } from "../modules/maintenance/adapters/driven/legacy-storage.adapter.ts"
import type { ReviewStore } from "../modules/findings/api.ts"
import { createFindingCheckService } from "../modules/findings/application/finding-check-service.ts"
import { createCodeHistoryService } from "../modules/findings/application/code-history-service.ts"
import { createGitCodeHistory } from "../modules/findings/adapters/driven/git-code-history.adapter.ts"
import type { PluginOptions } from "./server.ts"
import { createExplainerService } from "../modules/presentations/api"
import { createExplainerFiles } from "../modules/presentations/adapters/driven/explainer-files.adapter"

export function wireExplainerService(store: ReviewStore, now?: Clock) {
  return createExplainerService(
    {
      store,
      checkouts: createCheckoutResolver(),
      files: createExplainerFiles(),
      source: createReviewSourceAdapter(undefined, now),
    },
    now,
  )
}

export function wireCodeHistoryService(storage: JsonStorage | ReviewStore) {
  return createCodeHistoryService({ store: storeOf(storage), history: createGitCodeHistory() })
}

export function wireFindingCheckService(
  host: SessionHost & AgentHost,
  storage: JsonStorage | ReviewStore,
  now?: Clock,
) {
  return createFindingCheckService({
    store: storeOf(storage, now),
    sessions: createCheckSession(host),
    resolveReviewer: async (settings) => resolveAgentRoles(await agentsOf(host).list(), settings).reviewer,
  })
}

type Clock = () => number
type SessionHost = Pick<Plugin.Context, "session">
type AgentHost = Pick<Plugin.Context, "agent">
type CatalogHost = Pick<Plugin.Context, "model" | "provider">

const sessionsOf = (host: SessionHost) => createChatSession(host)
const agentsOf = (host: AgentHost) => createAgentDirectory(host)
const storeOf = (storage: JsonStorage | ReviewStore, now?: Clock): ReviewStore =>
  "appendReview" in storage ? storage : createCheckoutStore(storage, now)

export function wireFindingsService(storage: JsonStorage | ReviewStore, now?: Clock, pluginOptions?: PluginOptions) {
  return createFindingsService({ store: storeOf(storage, now), pluginOptions }, now)
}

export function wireDeferService(storage: JsonStorage | ReviewStore, now?: Clock) {
  return createDeferService({ store: storeOf(storage, now), issues: createDeferredIssueWriter() }, now)
}

export function wirePatchService(storage: JsonStorage | ReviewStore, now?: Clock) {
  return createPatchService({ store: storeOf(storage, now), patches: createExactPatchApplier() }, now)
}

export function wireReviewService(
  host: SessionHost & AgentHost,
  storage: JsonStorage | ReviewStore,
  now?: Clock,
  pluginOptions?: PluginOptions,
) {
  return createReviewService(
    {
      store: storeOf(storage, now),
      source: createReviewSourceAdapter(undefined, now),
      sessions: sessionsOf(host),
      agents: agentsOf(host),
      refs: createRefCatalog(),
      resolveReviewer: (agents, settings) => resolveAgentRoles(agents, settings).reviewer,
      pluginOptions,
    },
    now,
  )
}

/**
 * Optional one-line recap of Orca status changes for the dispatch tool's watch title, on a small
 * model (default `apple-local/recap`). Opt-in with CODE_BEAVER_ORCA_RECAP=1; the host's one-shot
 * `generate.text` shape is the one Brief Me uses from the TUI client and is unverified on the
 * server context, so any failure falls back to plain status counts.
 */
function orcaRecap(host: unknown, env: NodeJS.ProcessEnv = process.env) {
  if (env.CODE_BEAVER_ORCA_RECAP !== "1") return undefined
  const generate = (host as { generate?: { text?: unknown } } | undefined)?.generate?.text
  if (typeof generate !== "function") return undefined
  const [provider, name] = (env.CODE_BEAVER_ORCA_RECAP_MODEL || "apple-local/recap").split("/")
  if (!provider || !name) return undefined
  return async (changes: string, signal?: AbortSignal) => {
    const out = await (generate as (input: unknown) => Promise<unknown>)({
      prompt:
        "Summarize these Orca task status changes in one short line (max 15 words). Plain text only.\n\n" +
        changes.slice(0, 2000),
      model: { provider, name },
      ...(signal ? { signal } : {}),
    })
    const text = typeof out === "string" ? out : (out as { text?: unknown } | undefined)?.text
    return typeof text === "string" ? text : undefined
  }
}

export function wireDispatchService(
  host: SessionHost & AgentHost & Partial<CatalogHost>,
  storage: JsonStorage | ReviewStore,
  now?: Clock,
  changed?: (sessionID: string) => void | Promise<unknown>,
  enqueue?: Enqueue,
  deliverHidden?: (sessionID: string, text: string) => void,
) {
  return createDispatchService(
    {
      store: storeOf(storage, now),
      sessions: { get: (input) => host.session.get(input) as Promise<{ outcome?: string } | undefined> },
      agents: agentsOf(host),
      runner: createTaskRunner(host),
      ...(deliverHidden
        ? {
            channel: {
              switchAgent: (input) => sessionsOf(host).switchAgent(input),
              switchModel: (input) => sessionsOf(host).switchModel(input),
              prompt: (input) => sessionsOf(host).prompt(input),
              deliverHidden,
            } satisfies PlanChannel,
          }
        : {}),
      sessionModel: async (sessionID) => {
        const info = (await host.session.get({ sessionID })) as
          | { model?: { id: string; providerID: string; variant?: string } }
          | undefined
        return info?.model
          ? {
              providerID: info.model.providerID,
              modelID: info.model.id,
              ...(info.model.variant ? { variant: info.model.variant } : {}),
            }
          : undefined
      },
      ...(host.model && host.provider ? { catalog: createModelCatalog(host as CatalogHost) } : {}),
      orca: createOrcaTasks(),
      ...(orcaRecap(host) ? { recap: orcaRecap(host)! } : {}),
      ...(changed ? { changed } : {}),
      ...(enqueue ? { enqueue } : {}),
    },
    now,
  )
}

export function wireReportExportService(storage: JsonStorage | ReviewStore, now?: Clock) {
  return createReportExportService({ store: storeOf(storage, now), reports: createReportExporter() }, now)
}

export function wireMaintenanceService(
  host: SessionHost & Pick<Plugin.Context, "storage">,
  now?: Clock,
  store?: ReviewStore,
) {
  return createMaintenanceService(
    {
      store: store ?? createCheckoutStore(host.storage, now),
      storage: createLegacyStorage(host),
      sessions: sessionsOf(host),
      checkouts: createCheckoutResolver(),
      artifacts: createOwnedArtifacts(),
    },
    now,
  )
}
