import type { LegacyStorage, StorageEntry } from "../../ports/legacy-storage.ts"

/** The slice of the host's `storage` domain this adapter calls. */
export interface HostStorageApi {
  scan(input: {
    prefix: string
    after?: string
    limit?: number
  }): Promise<{ entries: readonly StorageEntry[]; next?: string }>
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  remove(key: string): Promise<void>
}

/** Delegates to `host.storage` at call time. */
export function createLegacyStorage(host: { readonly storage: HostStorageApi }): LegacyStorage {
  return {
    async scan(input) {
      const page = await host.storage.scan(input)
      return { entries: [...page.entries], next: page.next }
    },
    get: (key) => host.storage.get(key),
    set: (key, value) => host.storage.set(key, value),
    remove: (key) => host.storage.remove(key),
  }
}
