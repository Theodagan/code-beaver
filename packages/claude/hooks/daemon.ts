// The daemon, reached through its own CLI: it stays the only store and owner of the rules.

import type { EngineInterface } from 'claude-code'

export const INSTALL_HINT =
  'Install Code Beaver with `curl -fsSL https://raw.githubusercontent.com/Theodagan/code-beaver/main/install.sh | bash`, ' +
  'or build it (`cargo build --release`) and set the plugin’s “Code Beaver binary” option.'

/** Where to look, in order. A configured path is the only candidate: it is never replaced. */
export function candidates(configured: unknown, home: string | undefined): string[] {
  const own = typeof configured === 'string' ? configured.trim() : ''
  if (own) return [own]
  return [...(home ? [`${home}/.code-beaver/bin/code-beaver`] : []), 'code-beaver']
}

export async function findBinary($: EngineInterface, configured: unknown): Promise<string> {
  const paths = candidates(configured, await $.env.get('HOME'))
  for (const path of paths) {
    try {
      const { exitCode } = await $.process.run([path, 'version'])
      if (exitCode === 0) return path
    } catch {
      // Not there, or not runnable: try the next one.
    }
  }
  const where = paths.join(' or ')
  throw new Error(`Code Beaver is not installed: no working binary at ${where}. ${INSTALL_HINT}`)
}

/** The daemon's own words from a failed CLI run. */
export function errorText(stderr: string, exitCode: number): string {
  const text = stderr.trim().replace(/^code-beaver: /, '')
  return text || `code-beaver exited with status ${exitCode}`
}

export async function call<T>(
  $: EngineInterface,
  binary: string,
  method: string,
  params: Record<string, unknown>,
): Promise<T> {
  const { exitCode, stdout, stderr } = await $.process.run(
    [binary, 'call', method, JSON.stringify(params)],
    { timeoutMs: 120_000 },
  )
  if (exitCode !== 0) throw new Error(errorText(stderr, exitCode))
  return JSON.parse(stdout) as T
}

export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
