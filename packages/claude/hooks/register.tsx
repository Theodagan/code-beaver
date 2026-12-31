// Code Beaver in Claude Code: a thin client of the local daemon.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type {
  FindingDetail,
  FixTask,
  Notice,
  Reviewer,
  ReviewRequest,
  Snapshot,
  View,
} from '../types'
import { AGENT, HOST, LEAVE_GRACE_MS, MODELS, isCompanion, isHere } from './companion'
import type { HostEntry } from './companion'
import { call, findBinary, message } from './daemon'
import { READING_TOOLS, REVIEWER, refuseCommand } from './guard'
import { runLink } from './link'
import type { Send } from './link'
import { SCOPES, draw, lineText, openFindings } from './view'

const PANE = 'code-beaver'

// Change a shape tag when its value's fields change.
const view = atom({ plugin: 'code-beaver', key: 'view' } as const, { status: 'loading' } as View, { shape: 'view-1' })
const detail = atom({ plugin: 'code-beaver', key: 'detail' } as const, null as FindingDetail | null, { shape: 'detail-1' })
const notice = atom({ plugin: 'code-beaver', key: 'notice' } as const, null as Notice | null, { shape: 'notice-1' })
const note = atom({ plugin: 'code-beaver', key: 'note' } as const, '')
const serving = atom({ plugin: 'code-beaver', key: 'companion' } as const, false)
const scope = atom({ plugin: 'code-beaver', key: 'scope' } as const, 'uncommitted')
const reviewers = atom({ plugin: 'code-beaver', key: 'reviewers' } as const, {} as Record<string, Reviewer>, { shape: 'reviewers-1' })
const fixes = atom({ plugin: 'code-beaver', key: 'fixes' } as const, [] as FixTask[], { shape: 'fixes-1' })

type State = {
  scope: { checkoutId: string; scopeRef: string; canonicalDirectory: string }
  epoch: number
  findings: Snapshot['findings']
  requests: ReviewRequest[]
}

/** One load of the module: module variables start over at each reload, `$.state` stays. */
type Context = {
  configuredBinary: unknown
  binary?: string
  isWatching: boolean
  /** A session that stays up: an interactive one, or an Orca chat. A one-off run is neither. */
  isLive: boolean
  companion: {
    isEnabled: boolean
    isProcessInOrca: boolean
    /** The held connection, while there is one. */
    send?: Send
    directory: string
    isOn: boolean
    leaving: number
    claiming: Set<string>
  }
  actions: number
  agentTypes: Map<string, string>
}

const client = async ($: EngineInterface, ctx: Context) => (ctx.binary ??= await findBinary($, ctx.configuredBinary))

const rpc = async <T,>($: EngineInterface, ctx: Context, method: string, params: Record<string, unknown> = {}, directory?: string) =>
  call<T>($, await client($, ctx), method, { directory: directory ?? (await $.session.cwd()), ...params })

const actionId = (ctx: Context) => `claude-${Date.now().toString(36)}-${++ctx.actions}-${Math.random().toString(36).slice(2, 8)}`

const say = async ($: EngineInterface, ctx: Context, text: string, isError = false) => {
  await update($, notice, () => ({ text, isError }))
  $.ui.toast(text)
}

/** Reads the checkout from the daemon and redraws the pane and status line. */
const refresh = async ($: EngineInterface, ctx: Context) => {
  try {
    const state = await rpc<State>($, ctx, 'state.get')
    const snapshot: Snapshot = {
      checkoutId: state.scope.checkoutId,
      scopeRef: state.scope.scopeRef,
      epoch: state.epoch,
      findings: state.findings,
      requests: state.requests,
    }
    await update($, view, (): View => ({ status: 'ready', snapshot }))
    await follow($, ctx, state.scope.canonicalDirectory)
    const open = openFindings(state.findings).length
    $.ui.status(open ? `${open} open finding${open === 1 ? '' : 's'}` : undefined)
    const shown = await read($, detail)
    if (shown) {
      const now = state.findings.find(f => f.id === shown.id)
      if (!now) await update($, detail, () => null)
      else if (now.version !== shown.version) {
        const full = await rpc<FindingDetail>($, ctx, 'finding.get', { findingId: shown.id })
        await update($, detail, () => full)
      }
    }
    if (ctx.isLive) void watch($, ctx)
  } catch (error) {
    await update($, view, (): View => ({ status: 'unavailable', message: message(error) }))
    $.ui.status(undefined)
  }
}

/**
 * Holds one connection to the daemon: its events redraw the pane (nothing polls) and, in
 * companion mode, bring Orca's reviews. Reconnects with a growing delay, never starting a
 * daemon that was stopped.
 */
const watch = async ($: EngineInterface, ctx: Context) => {
  if (ctx.isWatching) return
  ctx.isWatching = true
  try {
    const { socket } = await rpc<{ socket: string }>($, ctx, 'status')
    for (let delay = 2000; ; delay = Math.min(delay * 2, 60_000)) {
      const heard = await runLink($, socket, {
        onOpen: send => connected($, ctx, send),
        onEvent: (method, params) => heed($, ctx, method, params),
        onError: error => $.ui.log(`companion: ${message(error)}`, { to: 'debug' }),
      })
      ctx.companion.send = undefined
      await serve($, ctx, false)
      if (heard) delay = 2000
      await $.clock.sleep(delay)
    }
  } catch (error) {
    $.ui.log(`live updates stopped: ${message(error)}`, { to: 'debug' })
  } finally {
    // The next refresh (a turn's end, the pane) connects again.
    ctx.isWatching = false
  }
}

const connected = async ($: EngineInterface, ctx: Context, send: Send) => {
  await send('subscribe')
  const { companion } = ctx
  if (!companion.isEnabled || !companion.directory) return
  companion.send = send
  await send('host.register', {
    host: HOST,
    version: (await $.session.version()).version,
    companion: false,
    directories: [companion.directory],
    agents: [AGENT],
    models: MODELS,
    // A mod cannot open a session: each review is a subagent of this one.
    sessions: [],
  })
  await evaluate($, ctx, (await send<{ hosts: HostEntry[] }>('hosts.list')).hosts)
}

const heed = ($: EngineInterface, ctx: Context, method: string, params: unknown) => {
  const lost = (error: unknown) => $.ui.log(`companion: ${message(error)}`, { to: 'debug' })
  if (method === 'state.changed') void refresh($, ctx)
  if (method === 'hosts.changed') void evaluate($, ctx, (params as { hosts?: HostEntry[] }).hosts ?? []).catch(lost)
  if (method === 'review.queued') {
    const queued = params as { requestId: string; host: string; directory?: string }
    if (queued.host === HOST && ctx.companion.isOn && isHere(queued.directory, ctx.companion.directory)) {
      void claim($, ctx, queued.requestId).catch(lost)
    }
  }
}

/** Enters companion mode at once; leaves it after a grace period. */
const evaluate = async ($: EngineInterface, ctx: Context, hosts: readonly HostEntry[]) => {
  const { companion } = ctx
  if (!companion.send) return
  if (isCompanion({ processInOrca: companion.isProcessInOrca, directory: companion.directory, hosts })) {
    companion.leaving++
    if (!companion.isOn) await serve($, ctx, true)
    return
  }
  if (!companion.isOn) return
  const leaving = ++companion.leaving
  await $.clock.sleep(LEAVE_GRACE_MS)
  if (leaving === companion.leaving) await serve($, ctx, false)
}

const serve = async ($: EngineInterface, ctx: Context, isOn: boolean) => {
  const { companion } = ctx
  if (companion.isOn === isOn) return
  companion.isOn = isOn
  await update($, serving, () => isOn)
  const { send } = companion
  if (!send) return
  await send('host.update', { companion: isOn })
  if (!isOn) return
  // Reviews queued while nobody was serving.
  const { requests } = await send<{ requests: { id: string }[] }>('review.pending', {
    directory: companion.directory,
    host: HOST,
  })
  for (const request of requests) await claim($, ctx, request.id)
}

/** The session moved to another checkout (a worktree, say): serve that one. */
const follow = async ($: EngineInterface, ctx: Context, directory: string) => {
  const { companion } = ctx
  if (companion.directory === directory) return
  companion.directory = directory
  // A lost connection registers the new directory when it comes back.
  await companion.send?.('host.update', { directories: [directory] }).catch(() => undefined)
}

/** Claims an Orca review and runs it in a reviewer subagent. Never relaunches. */
const claim = async ($: EngineInterface, ctx: Context, requestId: string) => {
  const { companion } = ctx
  const { send, directory } = companion
  if (!send || companion.claiming.has(requestId)) return
  companion.claiming.add(requestId)
  try {
    let request: { model?: string | null }
    try {
      // On the held connection: the claim names it as the claimant.
      request = await send('review.claim', { directory, requestId })
    } catch (error) {
      // Another companion won it, or it was cancelled.
      $.ui.log(`claim refused: ${message(error)}`, { to: 'debug' })
      return
    }
    try {
      const { brief } = await rpc<{ brief: string }>($, ctx, 'review.brief', { requestId }, directory)
      const agentId = await spawnReviewer($, ctx, brief, 'Code Beaver review from Orca', request.model ?? undefined)
      await update($, reviewers, all => ({ ...all, [agentId]: { kind: 'review', requestId, directory } satisfies Reviewer }))
      await send('review.launched', { directory, requestId, agent: AGENT, hostSessionId: await $.session.id() })
      $.ui.toast('Orca asked for a review: a read-only reviewer is running.')
    } catch (error) {
      await send('review.launched', { directory, requestId, agent: AGENT, error: message(error) })
      await send('review.ended', { directory, requestId, reason: 'failed to start' })
      await say($, ctx, `The review asked for in Orca did not start: ${message(error)}`, true)
    }
  } finally {
    companion.claiming.delete(requestId)
  }
}

/** Runs one write; the daemon's refusal is shown in its own words. */
const write = async ($: EngineInterface, ctx: Context, run: () => Promise<string>) => {
  try {
    await say($, ctx, await run())
    await update($, note, () => '')
  } catch (error) {
    await say($, ctx, message(error), true)
  }
  await refresh($, ctx)
}

const settle = async ($: EngineInterface, ctx: Context, terminalId: string, directory: string, outcome: string, excerpt?: string) => {
  try {
    await rpc($, ctx, 'terminal.ended', { terminalId, outcome, excerpt: excerpt?.slice(0, 500) }, directory)
  } catch (error) {
    $.ui.log(`could not settle ${terminalId}: ${message(error)}`, { to: 'debug' })
  }
}

/** Records a dispatch with the daemon and answers its prompt: the daemon writes it. */
const prepare = async ($: EngineInterface, ctx: Context, finding: FindingDetail, mode: 'task' | 'check') => {
  const seen = await read($, view)
  if (seen.status !== 'ready') throw new Error('Findings are not loaded yet')
  const prepared = await rpc<{ record: { id: string }; launches: { prompt: string }[] }>($, ctx, 'dispatch.prepare', {
    sessionId: `claude:${await $.session.id()}`,
    actionId: actionId(ctx),
    ids: [finding.id],
    versions: { [finding.id]: finding.version },
    expectedEpoch: seen.snapshot.epoch,
    agent: mode === 'check' ? REVIEWER : 'claude',
    mode,
  })
  const prompt = prepared.launches[0]?.prompt
  if (!prompt) throw new Error('The daemon prepared no prompt')
  const launched = (terminalId?: string, error?: string) =>
    rpc($, ctx, 'dispatch.launched', { recordId: prepared.record.id, findingIds: [finding.id], terminalId, error })
  return { prompt, recordId: prepared.record.id, launched }
}

const spawnReviewer = async ($: EngineInterface, ctx: Context, prompt: string, description: string, model?: string) => {
  const spawned = await $.agent.spawn({ prompt, description, subagentType: REVIEWER, model })
  if (spawned.deny !== undefined) throw new Error(spawned.deny)
  if (!spawned.agentId) throw new Error('The reviewer did not start')
  ctx.agentTypes.set(spawned.agentId, REVIEWER)
  return spawned.agentId
}

const startReview = async ($: EngineInterface, ctx: Context, reviewScope: string, focus: string): Promise<string> => {
  const directory = await $.session.cwd()
  const started = await rpc<{ request: ReviewRequest; prompt: string }>($, ctx, 'review.start', {
    sessionId: `claude:${await $.session.id()}`,
    actionId: actionId(ctx),
    scope: reviewScope,
    instructions: focus || undefined,
  })
  const { request, prompt } = started
  const isTracked = Object.values(await read($, reviewers)).some(
    r => r.kind === 'review' && r.requestId === request.id,
  )
  if (request.status !== 'uncertain' || isTracked) {
    throw new Error('A review from this session is still running; cancel it to start another.')
  }
  try {
    const agentId = await spawnReviewer($, ctx, prompt, 'Code Beaver review')
    await update($, reviewers, all => ({ ...all, [agentId]: { kind: 'review', requestId: request.id, directory } satisfies Reviewer }))
    await rpc($, ctx, 'review.launched', { requestId: request.id, agent: 'Claude Code', hostSessionId: agentId })
  } catch (error) {
    await rpc($, ctx, 'review.launched', { requestId: request.id, error: message(error) })
    await rpc($, ctx, 'review.ended', { requestId: request.id, reason: 'failed to start' })
    throw error
  }
  return 'Review started: a read-only reviewer is reading the captured changes.'
}

const select = async ($: EngineInterface, ctx: Context, id: string) => {
  try {
    const full = await rpc<FindingDetail>($, ctx, 'finding.get', { findingId: id })
    await update($, note, () => '')
    await update($, notice, () => null)
    await update($, detail, () => full)
  } catch (error) {
    await say($, ctx, message(error), true)
    await refresh($, ctx)
  }
}

const fix = ($: EngineInterface, ctx: Context, finding: FindingDetail) =>
  write($, ctx, async () => {
    const { prompt, recordId, launched } = await prepare($, ctx, finding, 'task')
    const terminalId = `claude:${await $.session.id()}:${recordId}`
    const directory = await $.session.cwd()
    await launched(terminalId)
    await update($, fixes, all => [...all, { terminalId, prompt, directory }])
    // Waits for the session to be idle, so it is not awaited here.
    void $.prompt.submit({ text: prompt }).then(
      async sent => {
        if (!('drop' in sent) || sent.drop === undefined) return
        await settle($, ctx, terminalId, directory, 'was not sent')
        await say($, ctx, `Fix not sent: ${sent.drop}`, true)
      },
      async (error: unknown) => {
        await settle($, ctx, terminalId, directory, 'was not sent')
        await say($, ctx, message(error), true)
      },
    )
    return `Sent the fix for ${finding.id} to this session. It stays open until it is reported resolved.`
  })

const check = ($: EngineInterface, ctx: Context, finding: FindingDetail) =>
  write($, ctx, async () => {
    const { prompt, launched } = await prepare($, ctx, finding, 'check')
    try {
      const agentId = await spawnReviewer($, ctx, prompt, `Check ${finding.id}`)
      const terminalId = `claude-agent:${agentId}`
      const directory = await $.session.cwd()
      await launched(terminalId)
      await update($, reviewers, all => ({ ...all, [agentId]: { kind: 'check', terminalId, directory } satisfies Reviewer }))
    } catch (error) {
      await launched(undefined, message(error))
      throw error
    }
    return `Checking whether ${finding.id} is still present.`
  })

const defer = ($: EngineInterface, ctx: Context, finding: FindingDetail) =>
  write($, ctx, async () => {
    const reason = (await read($, note)).trim()
    const { path } = await rpc<{ path: string }>($, ctx, 'finding.defer', {
      findingId: finding.id,
      expectedVersion: finding.version,
      actionId: actionId(ctx),
      sessionId: `claude:${await $.session.id()}`,
      reason: reason || undefined,
    })
    await update($, detail, () => null)
    return `Deferred ${finding.id}: ${path}`
  })

const ignore = ($: EngineInterface, ctx: Context, finding: FindingDetail) =>
  write($, ctx, async () => {
    const reason = (await read($, note)).trim()
    await rpc($, ctx, 'finding.disposition', {
      findingId: finding.id,
      expectedVersion: finding.version,
      state: 'ignored',
      reason: reason || undefined,
    })
    await update($, detail, () => null)
    return `Ignored ${finding.id}.`
  })

const resolve = ($: EngineInterface, ctx: Context, finding: FindingDetail) =>
  write($, ctx, async () => {
    const seen = await read($, view)
    if (seen.status !== 'ready') throw new Error('Findings are not loaded yet')
    const reason = (await read($, note)).trim()
    const { results } = await rpc<{ results: { resolved: boolean; error?: string }[] }>($, ctx, 'finding.resolve', {
      expectedCheckoutId: seen.snapshot.checkoutId,
      expectedEpoch: seen.snapshot.epoch,
      actionId: actionId(ctx),
      findings: [{ findingId: finding.id, expectedVersion: finding.version }],
      actor: 'user',
      note: reason || undefined,
    })
    const result = results[0]
    if (!result?.resolved) throw new Error(result?.error ?? 'Not resolved')
    await update($, detail, () => null)
    return `Resolved ${finding.id}.`
  })

const open = async ($: EngineInterface, ctx: Context) => {
  await refresh($, ctx)
  return $.ui.open({ id: PANE, title: 'Code Beaver', focus: true })
}

const isReviewer = async ($: EngineInterface, ctx: Context, agentId: string) => {
  let type = ctx.agentTypes.get(agentId)
  if (type === undefined) {
    type = (await $.agent.list()).find(a => a.id === agentId)?.type
    if (type !== undefined) ctx.agentTypes.set(agentId, type)
  }
  return type === REVIEWER || agentId in (await read($, reviewers))
}

export const register: Register = (on, options) => {
  const ctx: Context = {
    configuredBinary: options.binaryPath,
    isWatching: false,
    isLive: false,
    companion: {
      isEnabled: options.orcaCompanion !== false,
      isProcessInOrca: false,
      directory: '',
      isOn: false,
      leaving: 0,
      claiming: new Set(),
    },
    actions: 0,
    agentTypes: new Map(),
  }

  on('session.start', async ($, e, next) => {
    // Orca's chat drives Claude Code headless but keeps it up, and says so here.
    ctx.isLive = e.isInteractive || (await $.env.get('CLAUDE_CODE_ENTRYPOINT')) === 'orca'
    ctx.companion.isProcessInOrca = Boolean(
      (await $.env.get('ORCA_APP_VERSION')) ||
        (await $.env.get('ORCA_USER_DATA_PATH')) ||
        (await $.env.get('ORCA_CLI_COMMAND')),
    )
    await $.command.register({
      name: 'beaver',
      description: 'Code Beaver findings pane; `/beaver review` starts a review',
      argumentHint: '[review [uncommitted|all-vs-base|committed-vs-base|snapshot] [focus]]',
      immediate: true,
    })
    const started = await next(e)
    // What an earlier load of the module showed; the new connection decides again.
    await update($, serving, () => false)
    // A one-off run draws nothing and cannot host a review: leave the daemon alone until asked.
    if (ctx.isLive) void refresh($, ctx)
    return started
  })

  on('command.run', { command: 'beaver' }, async ($, e) => {
    const [verb, ...rest] = e.args.trim().split(/\s+/).filter(Boolean)
    if (verb === 'review') {
      const isScope = SCOPES.some(s => s.value === rest[0])
      const reviewScope = isScope ? rest[0]! : 'uncommitted'
      const focus = (isScope ? rest.slice(1) : rest).join(' ')
      try {
        const text = await startReview($, ctx, reviewScope, focus)
        await refresh($, ctx)
        return { text }
      } catch (error) {
        return { text: message(error) }
      }
    }
    if (verb !== undefined) return { text: 'Usage: /beaver, or /beaver review [scope] [focus]' }
    const opened = await open($, ctx)
    const seen = await read($, view)
    if (seen.status === 'unavailable') return { text: seen.message }
    if (opened.isPlaced || seen.status !== 'ready') return { text: 'Code Beaver pane opened.' }
    // Nothing draws panes here: answer in text.
    const list = openFindings(seen.snapshot.findings).map(
      f => `${f.id}  ${f.severity}  ${f.file}:${lineText(f.line)}  ${f.title}`,
    )
    return { text: list.length ? list.join('\n') : 'No open findings.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) =>
    draw(
      $.ui.resolve(e),
      {
        view: await read($, view),
        detail: await read($, detail),
        notice: await read($, notice),
        note: await read($, note),
        scope: await read($, scope),
        isCompanion: await read($, serving),
      },
      {
        select: id => void select($, ctx, id),
        back: () => void update($, detail, () => null),
        refresh: () => void refresh($, ctx),
        review: () =>
          void write($, ctx, async () => startReview($, ctx, await read($, scope), '')),
        cancel: requestId =>
          void write($, ctx, async () => {
            await rpc($, ctx, 'review.cancel', { requestId, confirmed: true })
            return 'Review cancelled.'
          }),
        nextScope: () =>
          void update($, scope, now => SCOPES[(SCOPES.findIndex(s => s.value === now) + 1) % SCOPES.length]!.value),
        setNote: value => void update($, note, () => value),
        fix: f => void fix($, ctx, f),
        check: f => void check($, ctx, f),
        defer: f => void defer($, ctx, f),
        ignore: f => void ignore($, ctx, f),
        resolve: f => void resolve($, ctx, f),
      },
    ),
  )

  // A reviewer the model dispatched itself (the review skill) is settled the same way.
  on('agent.spawn', async ($, e, next) => {
    const spawned = await next(e)
    if (e.subagentType !== REVIEWER || spawned.deny !== undefined || !spawned.agentId) return spawned
    const agentId = spawned.agentId
    ctx.agentTypes.set(agentId, REVIEWER)
    const requestId = /review-request-[0-9a-f]+/.exec(e.prompt)?.[0]
    if (requestId) {
      const directory = await $.session.cwd()
      await update($, reviewers, all => ({ ...all, [agentId]: { kind: 'review', requestId, directory } satisfies Reviewer }))
    }
    return spawned
  })

  // The reviewer's tool list still holds Bash: this is what keeps it read-only.
  on('tool.call', async ($, e, next) => {
    if (e.agentId === undefined || !(await isReviewer($, ctx, e.agentId))) return next(e)
    if (READING_TOOLS.includes(e.tool)) return next(e)
    if (e.tool !== 'Bash') return { deny: `Code Beaver reviews are read-only: ${e.tool} is not available.` }
    const own = await client($, ctx)
    // The brief names the daemon's own binary, which may differ from the client's path.
    const { binary: daemon } = await rpc<{ binary: string }>($, ctx, 'status')
    const refusal = refuseCommand(e.command, [own, daemon])
    if (refusal) return { deny: refusal }
    return next(e)
  }).catch(($, e, next) =>
    next.called || e.agentId === undefined
      ? next(e)
      : { deny: 'Code Beaver could not check this call, so it was refused.' },
  )

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      const waiting = await read($, fixes)
      if (waiting.some(f => !f.turnId && e.text.includes(f.prompt))) {
        await update($, fixes, all =>
          all.map(f => (!f.turnId && e.text.includes(f.prompt) ? { ...f, turnId: e.turnId } : f)),
        )
      }
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    const outcome = e.reason === 'answer' ? 'done' : 'stopped'
    if (e.agentId === undefined) {
      const ended = (await read($, fixes)).filter(f => f.turnId === e.turnId)
      // Ending a turn settles the task; the finding stays as the daemon has it.
      for (const task of ended) await settle($, ctx, task.terminalId, task.directory, outcome, e.answer)
      if (ended.length) await update($, fixes, all => all.filter(f => f.turnId !== e.turnId))
      if (ctx.isLive) void refresh($, ctx)
      return done
    }
    const reviewer = (await read($, reviewers))[e.agentId]
    if (!reviewer) return done
    if (reviewer.kind === 'check') await settle($, ctx, reviewer.terminalId, reviewer.directory, outcome, e.answer)
    else {
      try {
        // A no-op once the report is published.
        const { ended } = await rpc<{ ended: boolean }>($, ctx, 'review.ended', {
          requestId: reviewer.requestId,
          reason: outcome === 'done' ? 'finished' : 'stopped',
        }, reviewer.directory)
        if (ended) await say($, ctx, 'The reviewer finished without publishing a report.', true)
      } catch (error) {
        $.ui.log(`could not settle the review: ${message(error)}`, { to: 'debug' })
      }
    }
    if (ctx.isLive) void refresh($, ctx)
    return done
  })

  on('session.end', async ($, e, next) => {
    for (const task of await read($, fixes)) await settle($, ctx, task.terminalId, task.directory, 'stopped')
    await update($, fixes, () => [])
    // A reviewer outlives /clear; any other end takes it along, so its request must not stay active.
    if (e.reason !== 'clear') {
      for (const reviewer of Object.values(await read($, reviewers))) {
        if (reviewer.kind === 'check') await settle($, ctx, reviewer.terminalId, reviewer.directory, 'stopped')
        else
          await rpc($, ctx, 'review.ended', { requestId: reviewer.requestId, reason: 'stopped' }, reviewer.directory).catch(
            (error: unknown) => $.ui.log(`could not settle the review: ${message(error)}`, { to: 'debug' }),
          )
      }
    }
    return next(e)
  })
}
