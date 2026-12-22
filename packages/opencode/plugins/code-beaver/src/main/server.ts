// Composition root for the server plugin: every driven adapter meets its port here,
// once per plugin instance, around one shared ReviewStore.
import type { Plugin } from "@opencode/plugin"
import type { RequestQueue } from "./request-queue.ts"
import type { PlanChannel } from "../modules/dispatch/api.ts"
import { createCheckoutStore, type JsonStorage } from "../modules/findings/adapters/driven/checkout-store.adapter.ts"
import { createCheckoutResolver } from "../modules/findings/adapters/driven/checkout-resolver.adapter.ts"
import {
  wireExplainerService,
  wireDeferService,
  wireDispatchService,
  wireFindingsService,
  wireMaintenanceService,
  wirePatchService,
  wireReportExportService,
  wireReviewService,
  wireFindingCheckService,
  wireCodeHistoryService,
} from "./services.ts"
import type { CheckoutSettings } from "../contracts/review.ts"
import { withSettingsDefaults } from "./effective-store"

/**
 * Plugin options from opencode.json that provide defaults for checkout settings.
 * These can be overridden per-checkout through the settings panel.
 */
export interface PluginOptions extends Partial<CheckoutSettings> {
  /** Path to the daemon binary, or false to disable daemon mode. */
  daemon?: string | boolean
  /** Explicit daemon path override. */
  daemonPath?: string
}

export function composeServer(
  ctx: Pick<Plugin.Context, "agent" | "session" | "storage" | "model" | "provider">,
  now?: () => number,
  changed?: (sessionID: string) => void | Promise<unknown>,
  queue?: RequestQueue,
  deliverHidden?: PlanChannel["deliverHidden"],
  /** Where checkout documents live: the Code Beaver daemon when reachable, else opencode's storage. */
  storage: Plugin.Context["storage"] | JsonStorage = ctx.storage,
  /** Plugin options from opencode.json that provide defaults for checkout settings. */
  pluginOptions?: PluginOptions,
) {
  const store = withSettingsDefaults(createCheckoutStore(storage as JsonStorage, now), pluginOptions)
  return {
    explainer: wireExplainerService(store, now),
    checkouts: createCheckoutResolver(),
    findings: wireFindingsService(store, now, pluginOptions),
    dispatch: wireDispatchService(
      ctx,
      store,
      now,
      changed,
      queue ? (level, job) => queue.run(level, job) : undefined,
      deliverHidden,
    ),
    patches: wirePatchService(store, now),
    defer: wireDeferService(store, now),
    reports: wireReportExportService(store, now),
    reviews: wireReviewService(ctx, store, now, pluginOptions),
    checks: wireFindingCheckService(ctx, store, now),
    history: wireCodeHistoryService(store),
    maintenance: wireMaintenanceService(ctx, now, store),
  }
}

export type ServerServices = ReturnType<typeof composeServer>
