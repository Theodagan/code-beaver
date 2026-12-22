// Keeps the shared daemon ($CODE_BEAVER_HOME/bin/code-beaver) at least at this plugin's release.
// One file shared by both plugins: packages/orca/src/daemon-provision.ts is canonical and
// packages/opencode/.../daemon/daemon-provision.ts is a byte-for-byte copy (scripts/check.sh).
// Node only (no Bun, no Orca APIs), so it runs in either host.
import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

export const RELEASES = 'https://github.com/Theodagan/code-beaver/releases/download'

export type ProvisionResult =
  | { status: 'current'; version: string }
  | { status: 'installed'; version: string; previous: string | null }
  | { status: 'skipped'; reason: string }
  | { status: 'failed'; error: string; installed: string | null }

export interface ProvisionOptions {
  /** The plugin's release version: the daemon it needs at least. */
  version: string
  /** The shared daemon path. */
  target: string
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  arch?: string
  /** Downloads a release asset; tests replace it. */
  download?: (url: string) => Promise<Uint8Array>
}

/** `darwin-arm64`, `linux-x64`…: the per-OS release package suffix, or undefined when none ships. */
export function releasePlatform(platform: NodeJS.Platform = process.platform, arch: string = process.arch) {
  const os_ = platform === 'darwin' || platform === 'linux' ? platform : undefined
  const cpu = arch === 'arm64' || arch === 'x64' ? arch : undefined
  return os_ && cpu ? `${os_}-${cpu}` : undefined
}

/** -1, 0 or 1; prerelease and build suffixes are ignored. */
export function compareVersions(a: string, b: string) {
  const parts = (v: string) => v.replace(/^v/, '').split(/[-+]/)[0]!.split('.').map((n) => Number.parseInt(n, 10) || 0)
  const [x, y] = [parts(a), parts(b)]
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0) ? -1 : 1
  return 0
}

function run(file: string, args: string[], timeout = 10_000) {
  return new Promise<string>((resolve, reject) =>
    execFile(file, args, { timeout }, (error, stdout, stderr) =>
      error ? reject(new Error(String(stderr).trim() || error.message)) : resolve(String(stdout)),
    ),
  )
}

/** The version a daemon binary reports (`code-beaver version`), or null when it is missing or broken. */
export async function binaryVersion(file: string): Promise<string | null> {
  try {
    return /code-beaver (\d+\.\d+\.\d+\S*)/.exec(await run(file, ['version']))?.[1] ?? null
  } catch {
    return null
  }
}

async function fetchAsset(url: string): Promise<Uint8Array> {
  const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(120_000) })
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}

/**
 * Installs this release's daemon when the shared one is missing or older. Never downgrades and
 * never throws: on any failure the existing daemon (if any) stays in place.
 * `CODE_BEAVER_ASSET_DIR` reads release tarballs from a folder instead of GitHub (testing).
 */
export async function provisionDaemon(options: ProvisionOptions): Promise<ProvisionResult> {
  const env = options.env ?? process.env
  const installed = await binaryVersion(options.target)
  if (installed && compareVersions(installed, options.version) >= 0) return { status: 'current', version: installed }
  const platform = releasePlatform(options.platform, options.arch)
  if (!platform) return { status: 'skipped', reason: `no release daemon for ${options.platform ?? process.platform}-${options.arch ?? process.arch}` }
  const version = options.version.replace(/^v/, '')
  const asset = `theodagan-code-beaver-orca-${platform}-${version}.tgz`
  const source = env.CODE_BEAVER_ASSET_DIR ? path.join(env.CODE_BEAVER_ASSET_DIR, asset) : `${RELEASES}/v${version}/${asset}`
  const dir = path.dirname(options.target)
  let work: string | undefined
  try {
    await mkdir(dir, { recursive: true })
    // Same folder as the target, so the final rename is atomic.
    work = await mkdtemp(path.join(dir, '.provision-'))
    const bytes = env.CODE_BEAVER_ASSET_DIR ? await readFile(source) : await (options.download ?? fetchAsset)(source)
    const archive = path.join(work, asset)
    await writeFile(archive, bytes)
    await run('tar', ['-xzf', archive, '-C', work], 60_000)
    const binary = path.join(work, 'package', 'bin', 'code-beaver')
    await chmod(binary, 0o755)
    const got = await binaryVersion(binary)
    if (got !== version) throw new Error(`${asset} reports ${got ?? 'no version'}, expected ${version}`)
    // Another client may have installed a newer one meanwhile.
    const now = await binaryVersion(options.target)
    if (now && compareVersions(now, version) >= 0) return { status: 'current', version: now }
    await rename(binary, options.target)
    return { status: 'installed', version, previous: installed }
  } catch (error) {
    return { status: 'failed', error: `${source}: ${(error as Error).message}`, installed }
  } finally {
    if (work) await rm(work, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** Stops a running daemon (`code-beaver stop` never starts one); clients restart it on their next request. */
export async function stopDaemon(binary: string): Promise<boolean> {
  try {
    return (await run(binary, ['stop'])).trim() === 'stopped'
  } catch {
    return false
  }
}

/**
 * Provision, and stop a running older daemon after an upgrade so the next request starts the new
 * one. `quiet` is true when nothing happened worth logging (the daemon was already current).
 */
export async function ensureSharedDaemon(options: ProvisionOptions): Promise<{ quiet: boolean; message: string }> {
  const result = await provisionDaemon(options)
  switch (result.status) {
    case 'current':
      return { quiet: true, message: `shared daemon ${result.version} (needs ${options.version})` }
    case 'skipped':
      return { quiet: false, message: `shared daemon not provisioned: ${result.reason}` }
    case 'failed':
      return { quiet: false, message: `shared daemon not updated (${result.installed ?? 'none installed'}): ${result.error}` }
    case 'installed': {
      const stopped = await stopDaemon(options.target)
      return {
        quiet: false,
        message: `shared daemon ${result.previous ?? 'none'} -> ${result.version}${stopped ? '; stopped the running daemon' : ''}`,
      }
    }
  }
}
