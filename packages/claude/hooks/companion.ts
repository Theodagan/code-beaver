// Orca companion mode: this session also runs the reviews people start from Orca.
// Same formula as the OpenCode plugin:
//   companion = inOrca && Orca's Code Beaver worker is registered (it runs only while enabled)
//   inOrca    = this process has Orca's environment, or Orca registered this checkout as a workspace

export const HOST = 'claude'
/** The reviewer as Orca lists it; Orca preselects this name. */
export const AGENT = 'Sherlock'
export const MODELS: readonly string[] = ['opus', 'sonnet', 'haiku']
/** Leaving waits this long, so an Orca worker restart does not flap the mode. */
export const LEAVE_GRACE_MS = 10_000

export type HostEntry = { host?: string; workspaces?: string[] }

const within = (directory: string, root: string) => directory === root || directory.startsWith(`${root}/`)

export function isCompanion(input: {
  processInOrca: boolean
  directory: string
  hosts: readonly HostEntry[]
}): boolean {
  const orca = input.hosts.filter(h => h.host === 'orca')
  if (orca.length === 0) return false
  return input.processInOrca || orca.some(h => (h.workspaces ?? []).some(root => within(input.directory, root)))
}

/** Whether a queued review's directory is this session's checkout. */
export function isHere(queued: string | undefined, directory: string): boolean {
  return !queued || within(queued, directory) || within(directory, queued)
}
