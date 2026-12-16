// The checkout store's JSON storage, backed by the Code Beaver daemon for checkout documents.
// The plugin keeps its own domain logic (unchanged); the daemon is where the documents live, so
// Orca and the CLI see the same findings. Writes are compare-and-swap on the document revision:
// another writer (Orca, an agent's CLI) moving first refuses the write with "Findings changed;
// refresh and try again." exactly like a stale write in the plugin itself. Every other key
// (legacy session stores, presentations) stays in opencode's own plugin storage.
import { CHECKOUT_STORE_PREFIX } from "../modules/findings/api.ts"
import type { JsonStorage } from "../modules/findings/adapters/driven/checkout-store.adapter.ts"
import type { DaemonClient } from "../adapters/driven/daemon/daemon-client.ts"

export function createDaemonStorage(daemon: Pick<DaemonClient, "call">, fallback: JsonStorage): JsonStorage {
  /** The revision each document had when this process last read it (null: not stored yet). */
  const seen = new Map<string, number | null>()
  const isCheckout = (key: string) => key.startsWith(CHECKOUT_STORE_PREFIX)
  return {
    async get(key) {
      if (!isCheckout(key)) return fallback.get(key)
      const { document, revision } = await daemon.call<{ document: unknown; revision: number | null }>(
        "checkout.document.get",
        { checkoutId: key.slice(CHECKOUT_STORE_PREFIX.length) },
      )
      seen.set(key, document === null ? null : (revision ?? null))
      return document === null ? undefined : document
    },
    async set(key, value) {
      if (!isCheckout(key)) return fallback.set(key, value)
      const expectedRevision = seen.has(key) ? seen.get(key)! : null
      await daemon.call("checkout.document.put", { document: value, expectedRevision })
      const revision = (value as { revision?: unknown }).revision
      seen.set(key, typeof revision === "number" ? revision : null)
    },
    async remove(key) {
      if (!isCheckout(key)) return fallback.remove(key)
      throw new Error("Checkout documents are never removed; purge resets them")
    },
  }
}
