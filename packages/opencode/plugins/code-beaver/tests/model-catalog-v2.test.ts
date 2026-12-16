import { describe, expect, test } from "bun:test"
import { createModelCatalog } from "../src/modules/dispatch/adapters/driven/model-catalog.adapter"
import { dispatchModels } from "../src/modules/dispatch/api"
import { createCheckoutStore } from "../src/modules/findings/adapters/driven/checkout-store.adapter"
import { MemoryStorage, seed } from "./helpers-v2"

const PROVIDERS = [
  { id: "openai", name: "OpenAI" },
  { id: "openrouter", name: "OpenRouter" },
]

const MODELS = [
  { id: "gpt-6.1-terra", providerID: "openai", name: "GPT-6.1 Terra", status: "active", enabled: true },
  { id: "gpt-6.1-terra-fast", providerID: "openai", name: "GPT-6.1 Terra Fast", status: "active", enabled: true },
  { id: "z-ai/glm-5.3", providerID: "openrouter", name: "GLM 5.3", status: "active", enabled: true },
  { id: "retired-model", providerID: "openai", name: "Retired", status: "deprecated", enabled: true },
  { id: "off-model", providerID: "openai", name: "Off", status: "active", enabled: false },
]

function fakeCatalogHost() {
  return {
    model: { list: async () => ({ data: MODELS }) },
    provider: { list: async () => ({ data: PROVIDERS }) },
  }
}

describe("model catalog adapter: maps the host's id to modelID, drops deprecated/disabled entries", () => {
  test("lists every active, enabled model with its provider's display name, sorted by provider then name", async () => {
    const catalog = createModelCatalog(fakeCatalogHost())
    const models = await catalog.list()
    expect(models).toEqual([
      { providerID: "openai", modelID: "gpt-6.1-terra", name: "GPT-6.1 Terra", providerName: "OpenAI" },
      { providerID: "openai", modelID: "gpt-6.1-terra-fast", name: "GPT-6.1 Terra Fast", providerName: "OpenAI" },
      { providerID: "openrouter", modelID: "z-ai/glm-5.3", name: "GLM 5.3", providerName: "OpenRouter" },
    ])
  })

  test("restricts to the given provider IDs", async () => {
    const catalog = createModelCatalog(fakeCatalogHost())
    const models = await catalog.list(["openrouter"])
    expect(models).toEqual([
      { providerID: "openrouter", modelID: "z-ai/glm-5.3", name: "GLM 5.3", providerName: "OpenRouter" },
    ])
  })

  test("providers() lists every known provider regardless of any restriction", async () => {
    const catalog = createModelCatalog(fakeCatalogHost())
    expect(await catalog.providers()).toEqual(PROVIDERS)
  })
})

describe("dispatchModels query: the sheet's picker honors the settings-curated provider list", () => {
  test("with no restriction, every provider's models are offered", async () => {
    const storage = new MemoryStorage()
    const { context } = await seed(storage)
    const store = createCheckoutStore(storage, () => 100)
    const result = await dispatchModels({ store, catalog: createModelCatalog(fakeCatalogHost()) }, context)
    expect(result.restrictedTo).toEqual([])
    expect(result.models.map((m) => m.providerID).sort()).toEqual(["openai", "openai", "openrouter"])
    expect(result.providers).toEqual(PROVIDERS)
  })

  test("a settings restriction narrows the models offered but not the provider list", async () => {
    const storage = new MemoryStorage()
    const { context } = await seed(storage)
    const store = createCheckoutStore(storage, () => 100)
    await store.mutate(context, undefined, (state) => {
      state.settings.dispatchModelProviders = ["openai"]
    })
    const result = await dispatchModels({ store, catalog: createModelCatalog(fakeCatalogHost()) }, context)
    expect(result.restrictedTo).toEqual(["openai"])
    expect(result.models.every((m) => m.providerID === "openai")).toBe(true)
    expect(result.providers).toEqual(PROVIDERS)
  })
})
