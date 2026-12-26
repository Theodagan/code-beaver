import { expect, mock, test } from 'claude-code/testing'

import { isCompanion, isHere } from '../hooks/companion'

const orca = { host: 'orca', workspaces: ['/work/repo'] }

test('companion mode needs Orca’s worker, and this session in Orca', async () => {
  for (const processInOrca of [false, true])
    for (const hosts of [[], [orca], [{ ...orca, workspaces: ['/elsewhere'] }]]) {
      const registered = hosts.some(h => h.workspaces.includes('/work/repo'))
      expect(isCompanion({ processInOrca, directory: '/work/repo', hosts })).toBe(
        hosts.length > 0 && (processInOrca || registered),
      )
    }
  expect(isHere('/work/repo/src', '/work/repo')).toBe(true)
  expect(isHere('/work/repo-2', '/work/repo')).toBe(false)
})

const exit = (stdout: string) => ({
  exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false,
})

test('a review queued in Orca is claimed on the held connection, and a failed start is reported', async ($, on) => {
  mock.clock(on)
  const state = {
    scope: { checkoutId: 'c1', scopeRef: 'refs/heads/main', canonicalDirectory: '/work/repo' },
    epoch: 0, findings: [], requests: [],
  }
  const sent: { method: string; params: any }[] = []
  const output: string[] = []
  let wake: (() => void) | undefined
  const push = (message: unknown) => {
    output.push(`${JSON.stringify(message)}\n`)
    wake?.()
  }
  const replies: Record<string, unknown> = {
    'hosts.list': { hosts: [orca] },
    'review.pending': { requests: [] },
    'review.claim': { id: 'review-request-ab' },
  }

  on('env.get', (_, e) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
  on('session.cwd', () => ({ value: '/work/repo' }))
  on('session.id', () => ({ value: 's1' }))
  on('session.version', () => ({ value: { version: '2.0.0' } }) as never)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'beaver' } }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('agent.spawn', () => ({ model: 'm' }))
  on('process.run', (_, e: any) => {
    const [, verb, method] = e.argv as string[]
    if (verb === 'version') return { value: exit('code-beaver 0.1.9') }
    const answer =
      method === 'state.get' ? state : method === 'status' ? { socket: '/tmp/s' } : { brief: 'brief' }
    return { value: exit(JSON.stringify(answer)) }
  })
  on('process.open', () => ({ value: { token: 'child' } }) as never)
  on('process.close', () => ({ value: undefined }))
  on('process.send', (_, e: any) => {
    const { id, method, params } = JSON.parse(e.text)
    sent.push({ method, params })
    push({ id, result: replies[method] ?? {} })
    return { value: undefined }
  })
  on('process.read', async () => {
    while (!output.length) await new Promise<void>(resolve => (wake = resolve))
    return { value: { stream: 'stdout', text: output.shift()! } } as never
  })

  const settled = async (method: string) => {
    for (let i = 0; i < 2000 && !sent.some(s => s.method === method); i++) await Promise.resolve()
    return sent.find(s => s.method === method)?.params
  }

  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  expect((await settled('host.register')).host).toBe('claude')
  expect((await settled('host.update')).companion).toBe(true)

  push({ method: 'review.queued', params: { requestId: 'review-request-ab', host: 'claude', directory: '/work/repo' } })
  expect((await settled('review.claim')).requestId).toBe('review-request-ab')
  // The kit's stand-in spawn starts nobody, so this is the failed-start path.
  expect((await settled('review.ended')).reason).toBe('failed to start')
  expect((await settled('review.launched')).error).toContain('did not start')
})
