export interface StorageEntry {
  key: string
  value: unknown
}

/**
 * Raw host key/value storage, as maintenance needs it: paging over legacy
 * `findings-v1:*` ledgers and reading the raw checkout record before a sweep.
 */
export interface LegacyStorage {
  scan(input: { prefix: string; after?: string; limit?: number }): Promise<{ entries: StorageEntry[]; next?: string }>
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  remove(key: string): Promise<void>
}
