import { expect, test } from 'claude-code/testing'

const BIN = '/home/me/.code-beaver/bin/code-beaver'
const REPO = '/repo'

const finding = (id: string, severity: string, version = 1) => ({
  id, severity, version, state: 'open', title: `${severity} problem`, file: 'src/a.py', line: 2.0,
})
const state = {
  scope: { checkoutId: 'c1', scopeRef: 'refs/heads/main', canonicalDirectory: REPO },
  epoch: 7,
  findings: [finding('CB-0001', 'Low'), finding('CB-0002', 'High', 3)],
  requests: [],
}
const full = { ...finding('CB-0002', 'High', 3), context: 'x()', problem: 'boom', violation: 'rule', proposedFix: 'guard' }

const exit = (exitCode: number, stdout = '', stderr = '') => ({
  exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false,
})

const PANE = {
  plugin: 'code-beaver',
  component: 'Pane',
  requestId: 'code-beaver',
  props: {
    title: 'Code Beaver', isFocused: true, bodyColumns: 60, placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 }, view: {},
  },
} as const

type Sent = { method: string; params: Record<string, unknown> }

/** Stands for the engine and the daemon; `answers` overrides a method's reply. */
function engine(on: any, sent: Sent[], answers: Record<string, unknown> = {}) {
  const replies: Record<string, unknown> = {
    'state.get': state,
    'finding.get': full,
    status: { socket: '/tmp/s', binary: BIN },
    ...answers,
  }
  const statuses: (string | undefined)[] = []
  const toasts: string[] = []
  const commands: string[] = []
  on('env.get', () => ({ value: '/home/me' }))
  on('session.cwd', () => ({ value: REPO }))
  on('session.id', () => ({ value: 's1' }))
  on('command.register', () => ({ value: { command: 'beaver' } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', (_: unknown, e: any) => (statuses.push(e.text), { value: undefined }))
  on('ui.toast', (_: unknown, e: any) => (toasts.push(e.text), { value: undefined }))
  on('agent.spawn', () => ({ model: 'm' }))
  on('process.run', (_: unknown, e: any) => {
    const [, verb, method, json] = e.argv as string[]
    commands.push(e.argv.join(' '))
    if (verb === 'version') return { value: exit(0, 'code-beaver 0.1.9') }
    sent.push({ method: method!, params: JSON.parse(json!) })
    const reply = replies[method!]
    if (reply instanceof Error)
      return { value: exit(1, '', `code-beaver: ${reply.message}\n`) }
    return { value: exit(0, JSON.stringify(reply ?? {})) }
  })
  return { statuses, toasts, commands }
}

const run = async ($: any, args = '') =>
  $.command.run({ command: 'beaver', args, origin: { kind: 'human' }, presentation: 'inline' })

test('the pane lists open findings by severity and counts them', async ($, on) => {
  const sent: Sent[] = []
  const seen = engine(on, sent)
  await run($)
  expect(seen.statuses.at(-1)).toBe('2 open findings')

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const rows = (await ui.findAll({ type: 'Button' })).map(b => b.text).filter(t => t.startsWith('CB-'))
    expect(rows).toEqual(['CB-0002 High problem', 'CB-0001 Low problem'])
    await ui.unmount()
  }
})

test('resolve sends the checkout, epoch and version it was drawn from', async ($, on) => {
  const sent: Sent[] = []
  engine(on, sent, { 'finding.resolve': { results: [{ findingId: 'CB-0002', resolved: true }] } })
  await run($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'open-CB-0002' })
  await ui.press({ key: 'resolve' })
  const write = sent.find(s => s.method === 'finding.resolve')!.params
  expect(write.expectedCheckoutId).toBe('c1')
  expect(write.expectedEpoch).toBe(7)
  expect(write.findings).toEqual([{ findingId: 'CB-0002', expectedVersion: 3 }])
  expect(write.actor).toBe('user')
})

test('a refused write shows the daemon’s own words', async ($, on) => {
  const sent: Sent[] = []
  engine(on, sent, { 'finding.disposition': new Error('Finding changed; refresh before updating its state') })
  await run($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'open-CB-0002' })
  await ui.press({ key: 'ignore' })
  expect((await ui.find({ type: 'Text', text: /refresh before/ }))?.text).toBe(
    'Finding changed; refresh before updating its state',
  )
})

test('fix records a dispatch, submits the daemon’s prompt and settles the turn', async ($, on) => {
  const sent: Sent[] = []
  engine(on, sent, {
    'dispatch.prepare': { record: { id: 'dispatch-1' }, launches: [{ prompt: 'FIX CB-0002' }] },
  })
  const prompts: string[] = []
  on('prompt.submit', (_: unknown, e: any) => (prompts.push(e.text), { text: e.text }))
  on('turn.start', (_: unknown, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', (_: unknown, e: any) => ({ text: e.answer }))
  await run($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'open-CB-0002' })
  await ui.press({ key: 'fix' })

  expect(prompts).toEqual(['FIX CB-0002'])
  expect(sent.find(s => s.method === 'dispatch.prepare')!.params.versions).toEqual({ 'CB-0002': 3 })

  await $.turn.start({ text: 'FIX CB-0002', turnId: 't1' })
  await $.turn.complete({ turnId: 't1', reason: 'answer', answer: 'done', isAborted: false, durationMs: 1 } as never)
  expect(sent.find(s => s.method === 'terminal.ended')!.params.terminalId).toBe('claude:s1:dispatch-1')
  // A finished turn is never a resolution.
  expect(sent.some(s => s.method === 'finding.resolve')).toBe(false)
})

// The kit drops the `agentId` a stand-in spawn answers (only the engine sets one), so a
// started reviewer is covered by the real run; here: a failed start, and a silent end.
test('a review that cannot start is reported to the daemon as failed', async ($, on) => {
  const sent: Sent[] = []
  engine(on, sent, {
    'review.start': { request: { id: 'review-request-ab', status: 'uncertain', message: '' }, prompt: 'brief' },
  })
  const answer = await run($, 'review all-vs-base look at errors')
  expect(answer.text).toContain('did not start')
  const start = sent.find(s => s.method === 'review.start')!.params
  expect([start.scope, start.instructions]).toEqual(['all-vs-base', 'look at errors'])
  expect(sent.find(s => s.method === 'review.launched')!.params.error).toContain('did not start')
  expect(sent.find(s => s.method === 'review.ended')!.params.requestId).toBe('review-request-ab')
})

test('a reviewer that ends without publishing fails the request', async ($, on) => {
  const sent: Sent[] = []
  const seen = engine(on, sent, { 'review.ended': { ended: true } })
  on('state.get', (_: unknown, e: any, next: any) =>
    e.key === 'reviewers'
      ? {
          value: {
            value: { shape: 'reviewers-1', value: { 'agent-1': { kind: 'review', requestId: 'review-request-ab', directory: REPO } } },
            version: 1,
          },
        }
      : next(e),
  )
  on('turn.complete', (_: unknown, e: any) => ({ text: e.answer }))
  await $.turn.complete({ agentId: 'agent-1', turnId: 't', reason: 'answer', answer: 'no', durationMs: 1 } as never)
  expect(sent.find(s => s.method === 'review.ended')!.params.requestId).toBe('review-request-ab')
  expect(seen.toasts.at(-1)).toContain('without publishing')
})

test('the reviewer cannot write, and other loops are left alone', async ($, on) => {
  const sent: Sent[] = []
  engine(on, sent)
  on('agent.list', () => ({ value: [{ id: 'agent-1', type: 'code-beaver:reviewer' } as never] }))
  on('tool.call', () => ({ result: {} }))

  const edit = await $.tool.call({ tool: 'Edit', file_path: '/repo/a', old_string: 'a', new_string: 'b', agentId: 'agent-1' })
  expect(edit.deny).toContain('read-only')
  const rm = await $.tool.call({ tool: 'Bash', command: 'rm -rf src', agentId: 'agent-1' })
  expect(rm.deny).toContain('read-only')
  const cli = await $.tool.call({ tool: 'Bash', command: `${BIN} review brief --dir /repo --request r`, agentId: 'agent-1' })
  expect(cli.deny).toBeUndefined()
  const main = await $.tool.call({ tool: 'Bash', command: 'rm -rf src' })
  expect(main.deny).toBeUndefined()
})

test('a missing binary says how to install it', async ($, on) => {
  on('env.get', () => ({ value: '/home/me' }))
  on('session.cwd', () => ({ value: REPO }))
  on('command.register', () => ({ value: { command: 'beaver' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('process.run', () => ({ value: exit(127) }))
  const answer = await run($)
  expect(answer.text).toContain('install.sh')
})
