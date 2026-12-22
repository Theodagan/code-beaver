/** A selected shared backend must never silently become an independent findings pool. */
export async function connectDaemon<T extends { connect(): Promise<unknown>; close(): void }>(
  options: { daemon?: boolean | string; daemonPath?: string },
  find: (configured?: string) => string | undefined,
  create: (binary: string) => T,
): Promise<T | undefined> {
  if (options.daemon === false) return undefined
  const configured = options.daemonPath || (typeof options.daemon === "string" ? options.daemon : undefined)
  const binary = find(configured)
  if (!binary)
    throw new Error(
      "Code Beaver shared daemon is required but its binary is unavailable (expected ~/.code-beaver/bin/code-beaver; rerun the installer). Configure daemonPath or explicitly use daemon: false for standalone storage.",
    )
  const daemon = create(binary)
  try {
    await daemon.connect()
    return daemon
  } catch (cause) {
    daemon.close()
    throw new Error(
      "Code Beaver shared daemon could not connect; refusing separate storage. Restore the daemon and reload, or explicitly configure daemon: false for standalone storage.",
      { cause },
    )
  }
}
