import type { CheckoutSettings } from "../contracts/review"
import { mergeSettings } from "../contracts/settings"
import type { ReviewStore } from "../modules/findings/api"

/** All read-side consumers see the same effective settings. Writes retain only explicit overrides. */
export function withSettingsDefaults(store: ReviewStore, defaults?: Partial<CheckoutSettings>): ReviewStore {
  return {
    ...store,
    async get(checkout) {
      const state = await store.get(checkout)
      return { ...state, settings: mergeSettings(state.settings, defaults) }
    },
  }
}
