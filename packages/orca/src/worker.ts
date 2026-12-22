// The Code Beaver Orca worker: a thin client of the Code Beaver daemon (`code-beaver`, Rust).
// The daemon owns findings, reviews, git capture and the store; this worker owns what only Orca
// can do: knowing the focused workspace, launching agents, closing terminals, the status bar,
// notifications, and turning agent status events into "this reviewer/fixer finished".
import type { OrcaWorkerApi } from 'orca/worker'
import type { Navigate } from './protocol.ts'
import { execFile } from 'node:child_process'
import { constants, accessSync, statSync } from 'node:fs'
import { createConnection, type Socket } from 'node:net'
import { readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureSharedDaemon } from './daemon-provision.ts'

/** Agent CLIs Orca can launch (host API `agent.launch`). The default reviewer is listed first. */
const AGENTS = ['claude', 'codex', 'opencode', 'gemini', 'cursor', 'copilot', 'droid', 'qwen-code', 'kiro', 'grok', 'pi']

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void }

/** One connection to the daemon, reconnecting (and restarting it) when it goes away. */
class Daemon {
  private socket: Socket | null = null
  private connecting: Promise<Socket> | null = null
  private next = 1
  private pending = new Map<number, Pending>()
  private buffer = ''
  // Plain fields, not constructor parameter properties: Node's type stripping rejects those.
  private binary: () => Promise<string>
  private onEvent: (method: string, params: unknown) => void
  /** Runs after every (re)connection, e.g. to register this host again. */
  onConnect: (() => Promise<void>) | null = null
  private retry: ReturnType<typeof setTimeout> | null = null
  private closed = false
  constructor(binary: () => Promise<string>, onEvent: (method: string, params: unknown) => void) {
    this.binary = binary
    this.onEvent = onEvent
  }

  /** Keeps a connection open (and this host registered) across daemon restarts. */
  keepAlive(delay = 2000) {
    if (this.closed || this.socket || this.retry) return
    this.connect().catch(() => {
      this.retry = setTimeout(() => {
        this.retry = null
        this.keepAlive(Math.min(delay * 2, 60_000))
      }, delay)
      this.retry.unref?.()
    })
  }

  private async start(): Promise<string> {
    const binary = await this.binary()
    // `status` starts the daemon when nothing is listening and reports its socket.
    const out = await new Promise<string>((resolve, reject) =>
      execFile(binary, ['status'], { timeout: 10_000 }, (error, stdout, stderr) =>
        error ? reject(new Error(stderr.trim() || error.message)) : resolve(stdout),
      ),
    )
    const status = JSON.parse(out) as { socket?: string }
    if (!status.socket) throw new Error('The Code Beaver daemon did not report its socket')
    return status.socket
  }

  private connect(): Promise<Socket> {
    if (this.socket) return Promise.resolve(this.socket)
    this.connecting ??= (async () => {
      const socketPath = await this.start()
      const socket = await new Promise<Socket>((resolve, reject) => {
        const s = createConnection(socketPath)
        s.once('connect', () => resolve(s))
        s.once('error', reject)
      })
      socket.setEncoding('utf8')
      socket.on('data', (chunk: string) => this.read(chunk))
      const drop = () => {
        if (this.socket !== socket) return
        this.socket = null
        for (const { reject } of this.pending.values()) reject(new Error('The Code Beaver daemon went away; try again'))
        this.pending.clear()
        if (this.onConnect) this.keepAlive()
      }
      socket.on('close', drop)
      socket.on('error', drop)
      this.socket = socket
      await this.send(socket, 'subscribe', {})
      if (this.onConnect) await this.onConnect().catch(() => undefined)
      return socket
    })().finally(() => {
      this.connecting = null
    })
    return this.connecting
  }

  private read(chunk: string) {
    this.buffer += chunk
    let newline: number
    while ((newline = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, newline)
      this.buffer = this.buffer.slice(newline + 1)
      if (!line.trim()) continue
      let message: { id?: number | null; method?: string; params?: unknown; result?: unknown; error?: { message: string } }
      try {
        message = JSON.parse(line)
      } catch {
        continue
      }
      if (message.method && message.id === undefined) {
        this.onEvent(message.method, message.params)
        continue
      }
      const waiter = typeof message.id === 'number' ? this.pending.get(message.id) : undefined
      if (!waiter) continue
      this.pending.delete(message.id as number)
      if (message.error) waiter.reject(new Error(message.error.message))
      else waiter.resolve(message.result)
    }
  }

  private send(socket: Socket, method: string, params: unknown): Promise<unknown> {
    const id = this.next++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      socket.write(`${JSON.stringify({ id, method, params })}\n`)
    })
  }

  close() {
    this.closed = true
    if (this.retry) clearTimeout(this.retry)
    this.socket?.destroy()
    this.socket = null
  }

  async call<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const socket = await this.connect()
    return (await this.send(socket, method, params)) as T
  }
}

function executable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK)
    return statSync(file).isFile()
  } catch {
    return false
  }
}

/** What `deactivate` releases: the daemon connection and any report watchers. */
const cleanups: (() => void)[] = []

const SEVERITY_RANK: Record<string, number> = { High: 0, Medium: 1, Low: 2 }
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

type State = {
  scope: { checkoutId: string; scopeRef: string }
  revision: number
  epoch: number
  findings: { id: string; version: number; state: string; severity: string; title: string; file: string; line: unknown; assessment?: { outcome: string; explanation?: string } | null }[]
  reviews: { id: string; name?: string; counts: Record<string, number>; findingIds: string[]; sourceRequestId?: string | null }[]
  requests: { id: string; name?: string; status: string }[]
  [key: string]: unknown
}

/** The shared daemon the installer writes: `$CODE_BEAVER_HOME/bin`, by default `~/.code-beaver/bin`. */
export function sharedDaemonPath(env: NodeJS.ProcessEnv): string {
  return path.join(env.CODE_BEAVER_HOME || path.join(env.HOME ?? '', '.code-beaver'), 'bin', 'code-beaver')
}

/**
 * Where the daemon may be, in order: the Daemon path setting, the shared location the installer
 * writes (the OpenCode plugin looks there first too, so both plugins start the same daemon), the
 * per-OS npm package, the bundled bin, then PATH and the usual install folders.
 */
export function daemonCandidates(here: string, env: NodeJS.ProcessEnv, configured?: unknown): string[] {
  const platformPkg = `code-beaver-orca-${process.platform}-${process.arch}`
  return [
    typeof configured === 'string' && configured.trim() ? configured.trim() : '',
    sharedDaemonPath(env),
    // npm per-OS optional package (installed next to this plugin)
    path.join(here, '..', 'node_modules', '@theodagan', platformPkg, 'bin', 'code-beaver'),
    path.join(here, '..', 'node_modules', platformPkg, 'bin', 'code-beaver'),
    path.join(here, '..', '..', platformPkg, 'bin', 'code-beaver'),
    // when this plugin itself is installed as a package
    path.join(here, '..', '..', '..', '@theodagan', platformPkg, 'bin', 'code-beaver'),
    path.join(here, '..', '..', '..', platformPkg, 'bin', 'code-beaver'),
    path.join(here, '..', 'bin', 'code-beaver'),
    ...(env.PATH ?? '').split(path.delimiter).map((dir) => path.join(dir, 'code-beaver')),
    path.join(env.HOME ?? '', '.cargo', 'bin', 'code-beaver'),
    '/opt/homebrew/bin/code-beaver',
    '/usr/local/bin/code-beaver',
  ].filter(Boolean)
}

export default function activate(orca: OrcaWorkerApi): void {
  const here = path.dirname(fileURLToPath(import.meta.url))
  let focused = { workspaceId: '', path: '' }

  // Once per worker: bring the shared daemon up to this plugin's release (a catalog or folder
  // install carries no binary). A Daemon path setting means the person manages the daemon.
  let provisioned: Promise<void> | null = null
  const provision = () =>
    (provisioned ??= (async () => {
      const version = JSON.parse(readFileSync(path.join(here, '..', 'orca-plugin.json'), 'utf8')).version as string
      const { quiet, message } = await ensureSharedDaemon({ version, target: sharedDaemonPath(process.env) })
      if (!quiet) orca.log(message)
    })().catch((error) => orca.log(`shared daemon provisioning failed: ${(error as Error).message}`)))

  async function binary(): Promise<string> {
    const configured = await orca.settings.get('daemonPath').catch(() => undefined)
    if (!(typeof configured === 'string' && configured.trim())) await provision()
    const candidates = daemonCandidates(here, process.env, configured)
    const found = candidates.find(executable)
    if (!found)
      throw new Error(
        `The code-beaver daemon is not installed (looked in ${sharedDaemonPath(process.env)}, the @theodagan/code-beaver-orca-${process.platform}-${process.arch} package, the bundled bin, and PATH). Run the Code Beaver installer, build it (scripts/build-orca.sh) or set its path in Code Beaver settings.`,
      )
    return found
  }

  const daemon = new Daemon(binary, (method, params) => {
    if (method !== 'state.changed') return
    const summary = params as { checkoutId: string; open: number; reviews: number; activeReviews: number; scopeRef: string; revision: number }
    orca.panels.post('state.changed', summary)
    void statusBar(summary.open, summary.activeReviews)
    void checkWatched()
  })
  cleanups.push(() => daemon.close())

  let workspaceError = ''
  async function refreshWorkspace(): Promise<void> {
    try {
      const context = await orca.host.call('workspace.readContext', {})
      workspaceError = ''
      if (!context?.workspaceId) {
        focused = { workspaceId: '', path: '' }
        return
      }
      const listed = (await orca.host.call('workspace.list', {})) as { workspaces?: { id: string; path: string }[] }
      focused = { workspaceId: context.workspaceId, path: listed.workspaces?.find((w) => w.id === context.workspaceId)?.path ?? '' }
    } catch (error) {
      workspaceError = error instanceof Error ? error.message : String(error)
    }
  }
  const ready = refreshWorkspace()

  /** The focused workspace's checkout directory. Fails closed: never a guessed directory. */
  async function directory(): Promise<string> {
    await ready
    if (!focused.path) await refreshWorkspace()
    if (workspaceError) throw new Error(`Orca could not tell which workspace is focused: ${workspaceError}`)
    if (!focused.workspaceId) throw new Error('No workspace is focused; open a workspace to use Code Beaver')
    if (!focused.path) throw new Error('The focused workspace has no local path')
    return focused.path
  }

  /** Requests and dispatches belong to the Orca workspace they were started from. */
  const session = () => `orca:${focused.workspaceId}`

  async function call<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    return daemon.call<T>(method, { directory: await directory(), ...params })
  }

  async function statusBar(open: number, running: number) {
    const parts = [`${open} open`, running > 0 ? `${running} running` : '']
    await orca.host
      .call('statusBar.update', {
        id: 'open-findings',
        text: parts.filter(Boolean).join(' · '),
        tone: running > 0 ? 'accent' : open > 0 ? 'warning' : 'neutral',
        tooltip: `${plural(open, 'open Code Beaver finding')} in this checkout${running > 0 ? `; ${plural(running, 'agent')} running` : ''}. Click for a summary.`,
      })
      .catch(() => undefined)
  }

  async function agents(): Promise<string[]> {
    const preferred = await orca.settings.get('defaultReviewer').catch(() => undefined)
    const first = typeof preferred === 'string' && preferred.trim() ? preferred.trim() : 'claude'
    return [first, ...AGENTS.filter((a) => a !== first)]
  }

  async function notify(title: string, body: string) {
    await orca.host.call('notifications.show', { title, body: body.slice(0, 300) }).catch(() => undefined)
  }

  // ---- what finished: reviews this worker started and agents it dispatched -------------------

  /** Review requests launched from here, until they publish or end. */
  const watchedRequests = new Map<string, { dir: string; name?: string }>()
  /** Dispatched agents by terminal, until their terminal reports done. */
  const watchedTerminals = new Map<string, { dir: string; findingIds: string[]; mode: string; agent: string }>()
  const notified = new Set<string>()
  let checking: Promise<void> | null = null
  let recheck = false

  function countsText(counts: Record<string, number>): string {
    const parts = ['High', 'Medium', 'Low'].filter((s) => counts[s]).map((s) => `${counts[s]} ${s}`)
    return parts.length ? parts.join(', ') : 'no findings'
  }

  async function checkWatched(): Promise<void> {
    if (watchedRequests.size === 0) return
    if (checking) {
      recheck = true
      return checking
    }
    checking = (async () => {
      do {
        recheck = false
        const dirs = new Set([...watchedRequests.values()].map((w) => w.dir))
        for (const dir of dirs) {
          let state: State
          try {
            state = await daemon.call<State>('state.get', { directory: dir })
          } catch {
            continue
          }
          for (const [id, watch] of watchedRequests) {
            if (watch.dir !== dir) continue
            const request = state.requests.find((r) => r.id === id)
            if (!request || !['completed', 'failed', 'cancelled'].includes(request.status)) continue
            watchedRequests.delete(id)
            if (notified.has(id)) continue
            notified.add(id)
            const name = watch.name ?? request.name ?? 'Review'
            if (request.status === 'completed') {
              const review = state.reviews.find((r) => r.sourceRequestId === id)
              const total = review?.findingIds.length ?? 0
              void notify(`Review published: ${review?.name ?? name}`, total ? `${plural(total, 'finding')}: ${countsText(review!.counts)}.` : 'No findings: the reviewer found nothing to report.')
            } else if (request.status === 'failed') {
              void notify(`Reviewer ended without publishing: ${name}`, 'The review request was closed. Start a new review to try again.')
            }
          }
        }
      } while (recheck)
    })().finally(() => {
      checking = null
    })
    return checking
  }

  async function reportFinished(terminalId: string, ok: boolean, outcome: string | undefined) {
    const watch = watchedTerminals.get(terminalId)
    if (!watch) return
    watchedTerminals.delete(terminalId)
    let state: State
    try {
      state = await daemon.call<State>('state.get', { directory: watch.dir })
    } catch {
      return
    }
    const ids = watch.findingIds
    const findings = ids.map((id) => state.findings.find((f) => f.id === id)).filter((f) => f !== undefined)
    if (watch.mode === 'plan') {
      void notify('Planning agent finished', `${watch.agent} finished planning ${ids.join(', ')}.`)
    } else if (watch.mode === 'check') {
      const f = findings[0]
      const outcomeText = f?.assessment ? { present: 'still present', absent: 'no longer present', unknown: 'could not tell' }[f.assessment.outcome] ?? f.assessment.outcome : 'no answer recorded'
      void notify(`Check of ${ids[0]}: ${outcomeText}`, f?.assessment?.explanation ?? (ok ? `${watch.agent} finished without recording an assessment.` : `${watch.agent} stopped (${outcome}).`))
    } else if (!ok) {
      void notify(`Fixer for ${ids.join(', ')} failed`, `${watch.agent} stopped (${outcome ?? 'failure'}). The finding stays open.`)
    } else if (findings.length && findings.every((f) => f.state === 'fixed')) {
      void notify(`${ids.join(', ')} fixed`, `${watch.agent} reported the fix.`)
    } else {
      void notify(`Fixer for ${ids.join(', ')} finished`, `${watch.agent} finished its turn without reporting a fix yet.`)
    }
  }

  // ---- shared actions -------------------------------------------------------------------------

  type ReviewInput = {
    scope: string; base?: string; range?: string; paths?: string[]; instructions?: string; name?: string
    agent?: string; model?: string; intoSession?: string; host?: string; expectedFingerprint?: string
  }

  /**
   * Reviews run only through companion host plugins (the opencode plugin with its bundled
   * reviewer): the daemon queues the request for one that serves this checkout, which claims it
   * and starts the session. Orca never launches a reviewer itself.
   */
  async function startReview(input: ReviewInput): Promise<{ requestId: string; status: string; changedFiles: number }> {
    const dir = await directory()
    const companion = (await companions(dir))[0]
    const host = input.host || companion?.host || 'opencode'
    const agent = input.agent || (companion?.agents?.includes('Sherlock') ? 'Sherlock' : undefined)
    const started = await daemon.call<{ request: { id: string; status: string; name?: string; snapshot?: { changedFiles: string[] } } }>('review.start', {
      directory: dir,
      ...input,
      host,
      ...(agent ? { agent } : {}),
      sessionId: session(),
      actionId: crypto.randomUUID(),
    })
    const request = started.request
    if (request.status === 'queued') watchedRequests.set(request.id, { dir, name: input.name ?? request.name })
    return { requestId: request.id, status: request.status, changedFiles: request.snapshot?.changedFiles.length ?? 0 }
  }

  type HostEntry = { host: string; connection: string; companion?: boolean; directories?: string[]; workspaces?: string[]; agents?: string[]; models?: string[]; sessions?: { id: string; title?: string; agent?: string; busy?: boolean; updatedAt?: number }[]; version?: string }

  /** Companion host plugins serving this checkout (connected, in companion mode). */
  async function companions(dir: string): Promise<HostEntry[]> {
    const real = (() => {
      try {
        return realpathSync(dir)
      } catch {
        return dir
      }
    })()
    const { hosts } = await daemon.call<{ hosts: HostEntry[] }>('hosts.list')
    return hosts.filter(
      (h) => h.host !== 'orca' && h.companion && (h.directories ?? []).some((d) => d === '*' || real === d || real.startsWith(`${d}/`)),
    )
  }

  /** This Orca's workspaces, so an opencode plugin can tell it runs inside Orca. */
  async function registerHost() {
    const listed = (await orca.host.call('workspace.list', {}).catch(() => ({ workspaces: [] }))) as { workspaces?: { path: string; hostId?: string | null }[] }
    const workspaces = (listed.workspaces ?? []).filter((w) => !w.hostId || w.hostId === 'local').map((w) => w.path).filter(Boolean)
    await daemon.call('host.register', { host: 'orca', version: `api ${orca.api.major}.${orca.api.minor}`, workspaces })
  }
  daemon.onConnect = registerHost
  daemon.keepAlive()

  async function projectOf(workspaceId: string): Promise<string | null> {
    const listed = (await orca.host.call('workspace.list', {})) as { workspaces?: { id: string; projectId?: string | null }[] }
    return listed.workspaces?.find((w) => w.id === workspaceId)?.projectId ?? null
  }

  /** Open findings in the panel's order: severity, then age. */
  function openInOrder(state: State) {
    return state.findings
      .filter((f) => f.state === 'open')
      .sort((a, b) => (SEVERITY_RANK[a.severity] ?? 3) - (SEVERITY_RANK[b.severity] ?? 3) || a.id.localeCompare(b.id))
  }

  // ---- panel requests -------------------------------------------------------------------------

  orca.panels.handle('workspace.state', async () => {
    const state = await call<State>('state.get')
    const dispatch = await call<{ tasks: Record<string, { state: string }> }>('dispatch.status')
    const running =
      state.requests.filter((r) => ['queued', 'running', 'uncertain'].includes(r.status)).length +
      Object.values(dispatch.tasks).filter((t) => t.state === 'running').length
    void statusBar(state.findings.filter((f) => f.state === 'open').length, running)
    const serving = await companions(await directory()).catch(() => [])
    return {
      ...state,
      tasks: dispatch.tasks,
      agents: await agents(),
      companions: serving.map((h) => ({
        host: h.host,
        connection: h.connection,
        version: h.version ?? '',
        agents: h.agents ?? [],
        models: h.models ?? [],
        sessions: h.sessions ?? [],
      })),
      connections: (await daemon.call<{ hosts: HostEntry[] }>('hosts.list').catch(() => ({ hosts: [] }))).hosts.map((h) => h.connection),
      capabilities: { explain: true, models: [], focus: orca.host.has('terminal.focus'), resume: orca.host.has('agent.resume') },
    } as never
  })

  orca.panels.handle('daemon.status', async () => daemon.call('status') as never)
  orca.panels.handle('finding.get', async (input) => call('finding.get', input) as never)
  orca.panels.handle('finding.history', async (input) => call('finding.history', input) as never)
  orca.panels.handle('finding.patchPreview', async (input) => call('finding.patchPreview', input) as never)
  orca.panels.handle('review.get', async (input) => call('review.get', input) as never)
  orca.panels.handle('review.preview', async (input) => call('review.preview', input) as never)
  orca.panels.handle('review.refs', async () => call('review.refs') as never)
  orca.panels.handle('review.manage', async (input) => call('review.manage', input) as never)
  orca.panels.handle('review.export', async (input) => call('review.export', input) as never)
  orca.panels.handle('dispatch.preview', async (input) => call('dispatch.preview', input) as never)
  orca.panels.handle('settings.get', async () => call('settings.get') as never)
  orca.panels.handle('settings.update', async (input) => call('settings.update', input) as never)
  orca.panels.handle('maintenance.inspect', async () => call('maintenance.inspect') as never)
  orca.panels.handle('maintenance.reset', async (input) => call('maintenance.reset', { ...input, confirmed: true }) as never)
  orca.panels.handle('data.purge', async () => call('data.purge', { confirmed: true }) as never)
  orca.panels.handle('finding.directive', async (input) => call('finding.directive', input) as never)
  orca.panels.handle('finding.disposition', async (input) => call('finding.disposition', input) as never)
  orca.panels.handle('finding.fixChoice', async (input) => call('finding.fixChoice', input) as never)

  orca.panels.handle('finding.defer', async (input) =>
    call('finding.defer', { ...input, sessionId: session(), actionId: crypto.randomUUID() }) as never,
  )

  orca.panels.handle('finding.patchApply', async (input) =>
    call('finding.patchApply', { ...input, sessionId: session(), actionId: crypto.randomUUID(), confirmed: true }) as never,
  )

  orca.panels.handle('finding.resolve', async (input) => {
    const state = await call<State>('state.get')
    return call('finding.resolve', {
      expectedCheckoutId: state.scope.checkoutId,
      expectedEpoch: state.epoch,
      actionId: crypto.randomUUID(),
      findings: input.findings,
      actor: 'user',
      note: 'Resolved by the user in Orca',
    }) as never
  })

  orca.panels.handle('finding.open', async (input) => {
    const finding = await call<{ file: string }>('finding.get', input)
    await directory()
    await orca.host.call('editor.open', { workspaceId: focused.workspaceId, path: finding.file })
    return { opened: true }
  })

  orca.panels.handle('finding.explain', async (input) => {
    const { prompt } = await call<{ prompt: string }>('finding.explain', { findingId: input.findingId })
    await directory()
    const agent = input.agent || (await agents())[0]!
    const { terminalId } = await orca.host.call('agent.launch', { workspaceId: focused.workspaceId, agent, prompt })
    return { terminalId }
  })

  orca.panels.handle('review.resolveAndDissolve', async (input) => {
    const state = await call<State>('state.get')
    return call('review.resolveAndDissolve', { reviewId: input.reviewId, actionId: crypto.randomUUID(), expectedEpoch: state.epoch }) as never
  })

  orca.panels.handle('review.start', async (input) => {
    const { changedFiles: _files, ...result } = await startReview(input)
    return result
  })

  orca.panels.handle('review.cancel', async (input) => {
    watchedRequests.delete(input.requestId)
    return call('review.cancel', { requestId: input.requestId, confirmed: true }) as never
  })

  orca.panels.handle('dispatch.send', async (input) => {
    const dir = await directory()
    const state = await call<State>('state.get')
    const prepared = await daemon.call<{ record: { id: string }; launches: { findingIds: string[]; title: string; prompt: string }[] }>('dispatch.prepare', {
      directory: dir,
      sessionId: session(),
      actionId: crypto.randomUUID(),
      ids: input.ids,
      versions: input.versions,
      expectedEpoch: state.epoch,
      agent: input.agent,
      mode: input.mode,
      ...(input.model ? { model: input.model } : {}),
    })
    const failed: { findingIds: string[]; error: string }[] = []
    const started: { findingIds: string[]; title: string; terminalId: string }[] = []
    for (const launch of prepared.launches) {
      let terminalId: string | undefined
      let error: string | undefined
      try {
        if (input.newWorktree) {
          const projectId = await projectOf(focused.workspaceId)
          if (!projectId) throw new Error('This workspace has no project to create a worktree in')
          const created = await orca.host.call('workspace.create', { projectId, name: launch.title.slice(0, 40), agent: input.agent, prompt: launch.prompt })
          terminalId = created.terminalId
          if (!terminalId) throw new Error(`Workspace ${created.workspaceId} was created but its agent did not start`)
        } else {
          terminalId = (await orca.host.call('agent.launch', { workspaceId: focused.workspaceId, agent: input.agent, prompt: launch.prompt })).terminalId
        }
        started.push({ findingIds: launch.findingIds, title: launch.title, terminalId })
        watchedTerminals.set(terminalId, { dir, findingIds: launch.findingIds, mode: input.mode, agent: input.agent })
      } catch (cause) {
        error = cause instanceof Error ? cause.message : String(cause)
        failed.push({ findingIds: launch.findingIds, error })
      }
      await daemon.call('dispatch.launched', { directory: dir, recordId: prepared.record.id, findingIds: launch.findingIds, terminalId, error })
    }
    return { launched: started.length, started, failed }
  })

  orca.panels.handle('dispatch.cancel', async (input) => {
    const result = await call<{ terminals: string[] }>('dispatch.cancel', { ...input, confirmed: true })
    for (const terminalId of result.terminals) {
      watchedTerminals.delete(terminalId)
      await orca.host.call('terminal.close', { terminalId }).catch(() => undefined)
    }
    return result as never
  })

  /** Opens a checkout file in Orca (an explainer board opens in the Excalidraw editor). */
  orca.panels.handle('workspace.openFile', async (input) => {
    await directory()
    if (!input.path || input.path.startsWith('/') || input.path.split('/').includes('..')) throw new Error('Only files inside the checkout can be opened')
    await orca.host.call('editor.open', { workspaceId: focused.workspaceId, path: input.path })
    return { opened: true }
  })

  type Advice = string | { label: string; command?: string; prompt?: string }

  // Issue #11: a testing advice command runs in a new terminal of the focused workspace.
  orca.panels.handle('advice.run', async (input) => {
    const review = await call<{ name?: string; testingAdvice?: Advice[] }>('review.get', { reviewId: input.reviewId })
    const item = review.testingAdvice?.[input.index]
    const command = typeof item === 'object' ? item.command : undefined
    if (!command) throw new Error('This testing advice has no command to run')
    const label = typeof item === 'object' ? item.label : ''
    const { terminalId } = await orca.host.call('terminal.create', { workspaceId: focused.workspaceId, title: `Test: ${label}`.slice(0, 60), command })
    return { terminalId }
  })

  // ...and one or all actionable items go to one agent, which runs them and reports per check.
  orca.panels.handle('advice.dispatch', async (input) => {
    const built = await call<{ prompt: string; indexes: number[] }>('review.testPrompt', {
      reviewId: input.reviewId,
      ...(input.indexes ? { indexes: input.indexes } : {}),
    })
    const agent = input.agent || (await agents())[0]!
    const { terminalId } = await orca.host.call('agent.launch', { workspaceId: focused.workspaceId, agent, prompt: built.prompt })
    return { terminalId, count: built.indexes.length }
  })

  // Only on the person's click: opens the opencode session running a review in a terminal.
  orca.panels.handle('session.open', async (input) => {
    await directory()
    return orca.host.call('agent.resume', { workspaceId: focused.workspaceId, agent: 'opencode', sessionId: input.sessionId }) as never
  })

  // Only ever on the person's click in the panel: focusing switches what Orca shows.
  orca.panels.handle('terminal.focus', async (input) => orca.host.call('terminal.focus', { terminalId: input.terminalId }))

  orca.panels.handle('agents.setDefault', async (input) => {
    if (!AGENTS.includes(input.agent)) throw new Error(`Unknown agent: ${input.agent}`)
    await orca.settings.set('defaultReviewer', input.agent)
    return { agents: await agents() }
  })

  // ---- commands (the palette and the status bar item) ----------------------------------------

  const go = (to: Navigate) => orca.panels.post('navigate', to)

  async function summaryText(): Promise<string> {
    const state = await call<State>('state.get')
    const open = state.findings.filter((f) => f.state === 'open').length
    const running = state.requests.filter((r) => ['queued', 'running', 'uncertain'].includes(r.status)).length
    const branch = state.scope.scopeRef.replace('refs/heads/', '') || 'detached'
    return `Code Beaver · ${branch}: ${plural(open, 'open finding')}${running ? `, ${plural(running, 'review')} running` : ''}. The Code Beaver panel is in the right sidebar.`
  }

  orca.commands.register('code-beaver.open', async () => {
    go({ to: 'home' })
    return summaryText()
  })

  orca.commands.register('code-beaver.newReview', async () => {
    go({ to: 'launch' })
    return 'New review: choose what to review in the Code Beaver panel (right sidebar).'
  })

  orca.commands.register('code-beaver.reviewUncommitted', async () => {
    const started = await startReview({ scope: 'uncommitted' })
    if (started.status === 'queued') return `Review of ${plural(started.changedFiles, 'uncommitted file')} sent to opencode. Findings appear in the Code Beaver panel when it publishes.`
    return 'A review started from this workspace is still running; cancel it in the Code Beaver panel to start another.'
  })

  let cursor = ''
  orca.commands.register('code-beaver.nextFinding', async () => {
    const list = openInOrder(await call<State>('state.get'))
    if (list.length === 0) return 'No open Code Beaver findings in this checkout.'
    const next = list[(list.findIndex((f) => f.id === cursor) + 1) % list.length]!
    cursor = next.id
    go({ to: 'finding', findingId: next.id })
    return `${next.id} · ${next.severity} · ${next.title} — ${next.file}:${String(next.line)}`
  })

  // ---- Orca events ----------------------------------------------------------------------------

  // An agent finishing its turn settles the dispatch tasks and review requests it carried.
  orca.events.on('agent.status.changed', (event) => {
    if (event.state !== 'done' || !event.terminalId) return
    const terminalId = event.terminalId
    const outcome = event.mainAgent?.outcome
    const ok = !outcome || outcome === 'success' || outcome === 'unconfirmed'
    void (async () => {
      try {
        const result = await call<{ settledTasks: number; endedReviews: string[] }>('terminal.ended', {
          terminalId,
          outcome: ok ? 'done' : outcome,
          excerpt: event.title,
        })
        for (const id of result.endedReviews) {
          watchedRequests.delete(id)
          if (notified.has(id)) continue
          notified.add(id)
          void notify('Reviewer ended without publishing', 'The review request was closed. Start a new review to try again.')
        }
        if (result.settledTasks > 0) await reportFinished(terminalId, ok, outcome)
      } catch {
        /* another checkout's terminal, or no focused workspace */
      }
    })()
  })

  orca.events.on('workspace.changed', (event) => {
    // Fires for terminal changes too: only a different focused workspace switches the panel.
    const next = event?.context?.workspaceId ?? ''
    if (next !== focused.workspaceId) {
      void refreshWorkspace().then(() => {
        orca.panels.post('workspace.focused', { workspaceId: focused.workspaceId })
        void call<State>('state.get')
          .then((state) => statusBar(state.findings.filter((f) => f.state === 'open').length, 0))
          .catch(() => statusBar(0, 0))
      })
    }
    // Workspaces opened or closed: keep the registration current for companion plugins.
    void registerHost().catch(() => undefined)
  })
}

export function deactivate(): void {
  // The daemon keeps the state; it exits on its own once no client is connected.
  for (const cleanup of cleanups.splice(0)) cleanup()
}
