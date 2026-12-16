import type { CheckoutContext, ReviewStore } from "../../../findings/api.ts"
import type { ModelCatalog, ModelCatalogEntry } from "../../ports/model-catalog.ts"

export interface ModelCatalogResult {
  models: ModelCatalogEntry[]
  providers: { id: string; name: string }[]
  /** Provider IDs the settings restrict the picker to; empty means every known provider. */
  restrictedTo: string[]
}

/** The dispatch sheet's model picker: every model (settings-restricted), plus the full provider list to curate it. */
export async function dispatchModels(
  ports: { store: ReviewStore; catalog: ModelCatalog },
  checkout: CheckoutContext,
): Promise<ModelCatalogResult> {
  const state = await ports.store.get(checkout)
  const restrictedTo = state.settings.dispatchModelProviders ?? []
  const [models, providers] = await Promise.all([
    ports.catalog.list(restrictedTo.length ? restrictedTo : undefined),
    ports.catalog.providers(),
  ])
  return { models, providers, restrictedTo }
}
