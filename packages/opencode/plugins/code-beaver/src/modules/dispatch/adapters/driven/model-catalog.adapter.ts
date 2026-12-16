import type { ModelCatalog, ModelCatalogEntry } from "../../ports/model-catalog.ts"

interface HostModelInfo {
  id: string
  providerID: string
  name: string
  status: string
  enabled: boolean
}

/** The slice of the host's `model`/`provider` domains this adapter calls. */
export interface HostCatalogApi {
  model: { list(): Promise<{ data: readonly HostModelInfo[] }> }
  provider: { list(): Promise<{ data: readonly { id: string; name: string }[] }> }
}

/**
 * Delegates to `host.model`/`host.provider` at call time. `id` (not `modelID`) is the field the
 * host expects back on `session.create`/`switchModel`, so that is what becomes `modelID` here —
 * see docs/plans/fire-on-click-dispatch-f1c7e2/spike-results.md, S-model part 2.
 */
export function createModelCatalog(host: HostCatalogApi): ModelCatalog {
  async function providers() {
    return [...(await host.provider.list()).data]
  }
  return {
    providers,
    async list(providerIDs) {
      const [models, providerList] = await Promise.all([host.model.list(), providers()])
      const providerName = new Map(providerList.map((provider) => [provider.id, provider.name]))
      const scope = providerIDs?.length ? new Set(providerIDs) : undefined
      const entries: ModelCatalogEntry[] = []
      for (const model of models.data) {
        if (model.status === "deprecated" || model.enabled === false) continue
        if (scope && !scope.has(model.providerID)) continue
        entries.push({
          providerID: model.providerID,
          modelID: model.id,
          name: model.name,
          providerName: providerName.get(model.providerID) ?? model.providerID,
        })
      }
      entries.sort((a, b) => a.providerName.localeCompare(b.providerName) || a.name.localeCompare(b.name))
      return entries
    },
  }
}
