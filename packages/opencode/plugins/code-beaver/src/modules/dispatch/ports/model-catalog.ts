/** One model the dispatch sheet's picker can offer. */
export interface ModelCatalogEntry {
  providerID: string
  modelID: string
  /** The host's display name, e.g. "GPT-6.1 Terra Fast". */
  name: string
  /** The provider's display name, e.g. "OpenAI". */
  providerName: string
}

/**
 * The host's model/provider catalog, read straight from `ctx.model`/`ctx.provider` — no
 * availability filtering (the host exposes none cheaply; see
 * docs/plans/fire-on-click-dispatch-f1c7e2/spike-results.md, S-model part 2). The user picks;
 * a picked model that turns out to be unusable fails exactly as it would from a hand-typed one.
 */
export interface ModelCatalog {
  /** Every known model, optionally restricted to `providerIDs` (settings-curated). */
  list(providerIDs?: readonly string[]): Promise<ModelCatalogEntry[]>
  /** Every known provider, for the settings curation picker. */
  providers(): Promise<{ id: string; name: string }[]>
}
