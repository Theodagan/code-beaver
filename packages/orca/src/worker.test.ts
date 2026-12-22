// Runs src/worker.ts against the real code-beaver daemon over a mocked Orca host and a throwaway
// git repository: review → publish (through the CLI, as a reviewer agent would) → export →
// dispatch → agent done → check → patch → commands, with the notifications each step owes. Needs the daemon binary: scripts/build-orca.sh, or CODE_BEAVER_BIN.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { execFileSync } from 'node:child_process'
import { createConnection } from 'node:net'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as main from './worker.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const binary = process.env.CODE_BEAVER_BIN ?? path.join(here, '..', 'bin', 'code-beaver')

/** Waits up to a second for something the worker does in the background. */
async function eventually(check: () => boolean | Promise<boolean>, what: string) {
  for (let i = 0; i < 50; i++) {
    if (await check()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  assert.fail(`timed out: ${what}`)
}

/**
 * A stand-in for the opencode plugin in companion mode: registers for `dir`, claims every review
 * queued for opencode and reports it running in session `ses_review` (the real plugin also
 * starts that session and queues its reviewer prompt; see packages/opencode).
 */
async function fakeCompanion(dir: string) {
  const status = JSON.parse(execFileSync(binary, ['status']).toString()) as { socket: string }
  const socket = createConnection(status.socket)
  await new Promise<void>((resolve, reject) => socket.once('connect', resolve).once('error', reject))
  socket.setEncoding('utf8')
  let next = 1
  let buffer = ''
  const pending = new Map<number, (message: { result?: unknown; error?: { message: string } }) => void>()
  const call = (method: string, params: Record<string, unknown>) =>
    new Promise<unknown>((resolve, reject) => {
      const id = next++
      pending.set(id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)))
      socket.write(`${JSON.stringify({ id, method, params })}\n`)
    })
  socket.on('data', (chunk: string) => {
    buffer += chunk
    let at: number
    while ((at = buffer.indexOf('\n')) >= 0) {
      const message = JSON.parse(buffer.slice(0, at)) as { id?: number; method?: string; params?: { requestId?: string; host?: string }; result?: unknown; error?: { message: string } }
      buffer = buffer.slice(at + 1)
      if (typeof message.id === 'number') pending.get(message.id)?.(message)
      else if (message.method === 'review.queued' && message.params?.host === 'opencode') {
        const requestId = message.params.requestId!
        void call('review.claim', { directory: dir, requestId })
          .then((request) => call('review.launched', { directory: dir, requestId, agent: (request as { agent?: string }).agent ?? 'Sherlock', hostSessionId: 'ses_review' }))
          .catch(() => undefined)
      }
    }
  })
  await call('host.register', { host: 'opencode', version: 'test', companion: true, directories: [dir], agents: ['Sherlock'], sessions: [] })
  await call('subscribe', {})
  return { call, close: () => socket.destroy() }
}

function repository(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cbw-'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 't@example.com')
  git('config', 'user.name', 'tester')
  mkdirSync(path.join(dir, 'src'))
  writeFileSync(path.join(dir, 'src/app.ts'), 'export const a = 1\n')
  git('add', '.')
  git('commit', '-qm', 'init')
  writeFileSync(path.join(dir, 'src/app.ts'), 'export const a = JSON.parse(input)\n')
  return execFileSync('pwd', ['-P'], { cwd: dir }).toString().trim()
}

test('review, publish, export, dispatch, check, patch and commands through the daemon', async () => {
  assert.ok(existsSync(binary), `daemon binary missing at ${binary}; run scripts/build-orca.sh`)
  const home = mkdtempSync(path.join(tmpdir(), 'cbh-'))
  process.env.CODE_BEAVER_HOME = home
  const repo = repository()
  const host = mockHost({
    settings: { daemonPath: binary, defaultReviewer: 'codex' },
    results: {
      'workspace.readContext': { workspaceId: 'w1', branch: 'main', displayName: 'repo', terminals: [] },
      'workspace.list': {
        workspaces: [{ id: 'w1', kind: 'worktree', name: 'repo', projectId: 'p1', path: repo, branch: 'main', hostId: 'local' }],
        truncated: false,
      },
      'agent.launch': { terminalId: 'term-review' },
      'statusBar.update': { ok: true },
      'notifications.show': { delivered: true },
      'terminal.close': { closed: true },
      'editor.open': { opened: true },
      'terminal.focus': { focused: true },
      'agent.resume': { terminalId: 'term-session', started: true },
      'terminal.create': { terminalId: 'term-test' },
    },
  })
  const worker = await mountWorker(main, { host })
  try {
    const empty = await worker.request('workspace.state')
    assert.equal(empty.findings.length, 0)
    assert.equal(empty.agents[0], 'codex', 'the default reviewer is offered first')

    const preview = await worker.request('review.preview', { scope: 'uncommitted' })
    assert.deepEqual(preview.changedFiles, ['src/app.ts'])

    // Reviews run only through a companion host plugin: none connected yet, so none starts.
    await assert.rejects(worker.request('review.start', { scope: 'uncommitted', name: 'worker test' }), /No opencode companion serves this checkout/)
    // The worker registered this Orca's workspaces, so an opencode plugin can tell it runs here.
    const companion = await fakeCompanion(repo)
    const registry = (await companion.call('hosts.list', {})) as { hosts: { host: string; workspaces?: string[] }[] }
    assert.deepEqual(registry.hosts.find((h) => h.host === 'orca')?.workspaces, [repo])
    const ready = await worker.request('workspace.state')
    assert.deepEqual(ready.companions.map((c) => `${c.host}:${c.agents.join(',')}`), ['opencode:Sherlock'])

    const started = await worker.request('review.start', { scope: 'uncommitted', name: 'worker test', model: 'anthropic/claude-sonnet' })
    assert.equal(started.status, 'queued')
    await eventually(async () => (await worker.request('workspace.state')).requests.find((r) => r.id === started.requestId)?.status === 'running', 'the companion claims and launches it')
    assert.equal(host.callsOf('agent.launch').length, 0, 'Orca never launches a reviewer itself')
    const claimed = (await worker.request('workspace.state')).requests.find((r) => r.id === started.requestId)!
    assert.equal(claimed.host, 'opencode')
    assert.equal(claimed.agent, 'Sherlock', 'the bundled reviewer is chosen when the companion has it')
    assert.equal(claimed.model, 'anthropic/claude-sonnet')
    assert.equal(claimed.hostSessionId, 'ses_review')
    // Open shows that session in Orca, on the person's click.
    await worker.request('session.open', { sessionId: 'ses_review' })
    assert.deepEqual(host.callsOf('agent.resume'), [{ workspaceId: 'w1', agent: 'opencode', sessionId: 'ses_review' }])
    // The reviewer reads its brief (as a CLI-based reviewer would) and publishes.
    const brief = execFileSync(binary, ['review', 'brief', '--dir', repo, '--request', started.requestId]).toString()
    assert.match(brief, /review source --dir/)
    assert.match(brief, /review publish --dir/)

    const running = await worker.request('workspace.state')
    const request = running.requests.find((r) => r.id === started.requestId)!
    assert.equal(request.status, 'running')

    // The reviewer agent publishes through the CLI, exactly as its prompt says; the first
    // finding carries an exact patch.
    const fingerprint = /--fingerprint (\S+)/.exec(brief)![1]!
    const report = path.join(home, 'report.json')
    writeFileSync(report, JSON.stringify({
      language: 'en',
      summary: 'Parses untrusted input.',
      steering: { detected: false, files: [], status: 'Warn' },
      changes: [{ file: 'src/app.ts', purpose: 'parse input' }],
      findings: [
        {
          file: 'src/app.ts', line: 1, severity: 'High', type: 'bug', title: 'JSON.parse can throw',
          context: 'JSON.parse(input)', problem: 'Malformed input throws', violation: 'Handle untrusted input',
          fix_suggestion: 'Wrap in try/catch',
        },
        {
          file: 'src/app.ts', line: 1, severity: 'Medium', type: 'logic', title: 'input is undeclared',
          context: 'export const a = JSON.parse(input)', problem: 'input is not defined in this module', violation: 'Modules declare what they use',
          fix_suggestion: 'Take input as a parameter',
        },
      ],
      testingAdvice: ['unit test malformed input', { label: 'Malformed JSON is rejected', command: 'node --test test/parse.test.ts', prompt: 'Add a test that feeds {bad json to the parser' }],
      patches: { 0: 'diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-export const a = JSON.parse(input)\n+export const a = safeParse(input)\n' },
    }))
    const published = execFileSync(binary, ['review', 'publish', '--dir', repo, '--request', started.requestId, '--fingerprint', fingerprint, '--file', report]).toString()
    assert.match(published, /CB-0001, CB-0002/)
    await eventually(() => host.callsOf('notifications.show').some((n) => /Review published: worker test/.test((n as { title: string }).title)), 'a published review is announced')
    assert.match((host.callsOf('notifications.show').at(-1) as { body: string }).body, /2 findings: 1 High, 1 Medium/)

    const after = await worker.request('workspace.state')
    const v = (id: string, s = after) => s.findings.find((f) => f.id === id)!.version
    assert.deepEqual(after.findings.map((f) => f.id), ['CB-0001', 'CB-0002'])
    assert.equal(after.reviews[0]!.name, 'worker test')
    assert.equal(after.reviews[0]!.sourceRequestId, started.requestId)
    assert.equal(typeof after.capabilities.explain, 'boolean')
    assert.deepEqual(after.capabilities.models, [], 'Orca cannot pass a model to agent.launch')
    const detail = await worker.request('finding.get', { findingId: 'CB-0001' })
    assert.equal(detail.problem, 'Malformed input throws')
    assert.match(detail.excerpt, /^## CB-0001 · High · JSON.parse can throw/)

    // Export the report in French: written under docs/reports/, never overwriting.
    const exported = await worker.request('review.export', { reviewId: after.reviews[0]!.id, language: 'fr' })
    assert.match(exported.path, /^docs\/reports\/.*worker-test\.md$/)
    assert.match(readFileSync(path.join(repo, exported.path), 'utf8'), /## Constats/)

    // The exact prompt is previewed without recording anything.
    const previewed = await worker.request('dispatch.preview', { ids: ['CB-0001'], mode: 'task' })
    assert.match(previewed.launches[0]!.prompt, /resolve CB-0001 --dir/)

    host.respond('agent.launch', { terminalId: 'term-fix' })
    const sent = await worker.request('dispatch.send', { ids: ['CB-0001'], versions: { 'CB-0001': v('CB-0001') }, agent: 'claude', mode: 'task' })
    assert.deepEqual(sent, { launched: 1, started: [{ findingIds: ['CB-0001'], title: 'Fix CB-0001: JSON.parse can throw', terminalId: 'term-fix' }], failed: [] })
    const fix = host.callsOf('agent.launch')[0] as { prompt: string }
    assert.equal(fix.prompt, previewed.launches[0]!.prompt, 'the preview is exactly what the agent receives')
    assert.equal((await worker.request('workspace.state')).tasks['CB-0001']!.state, 'running')

    // Focus only ever happens on a click: the panel asks, the worker focuses that terminal.
    assert.deepEqual(await worker.request('terminal.focus', { terminalId: 'term-fix' }), { focused: true })
    assert.deepEqual(host.callsOf('terminal.focus'), [{ terminalId: 'term-fix' }])

    await worker.emit('agent.status.changed', { workspaceId: 'w1', paneKey: 'p', terminalId: 'term-fix', state: 'done', receivedAt: Date.now() })
    await eventually(async () => (await worker.request('workspace.state')).tasks['CB-0001']!.state === 'done', 'the fixer settles')
    await eventually(() => host.callsOf('notifications.show').some((n) => /Fixer for CB-0001 finished/.test((n as { title: string }).title)), 'the fixer finishing is announced')

    // Check if still present: the agent answers through the CLI; its answer is announced.
    host.respond('agent.launch', { terminalId: 'term-check' })
    const checked = await worker.request('dispatch.send', { ids: ['CB-0002'], versions: { 'CB-0002': v('CB-0002') }, agent: 'codex', mode: 'check' })
    assert.equal(checked.started[0]!.title, 'Check CB-0002')
    const checkPrompt = (host.callsOf('agent.launch').at(-1) as { prompt: string }).prompt
    assert.match(checkPrompt, /assess CB-0002 present --dir/)
    assert.ok(checkPrompt.length < 4096)
    execFileSync(binary, ['assess', 'CB-0002', 'absent', '--dir', repo, '--note', 'input is now a parameter'], { env: { ...process.env, CODE_BEAVER_ACTOR: 'codex' } })
    await worker.emit('agent.status.changed', { workspaceId: 'w1', paneKey: 'p', terminalId: 'term-check', state: 'done', receivedAt: Date.now() })
    await eventually(() => host.callsOf('notifications.show').some((n) => (n as { title: string }).title === 'Check of CB-0002: no longer present'), 'the check result is announced')
    const assessed = (await worker.request('workspace.state')).findings.find((f) => f.id === 'CB-0002')!
    assert.equal(assessed.assessment?.outcome, 'absent')
    assert.equal((await worker.request('workspace.state')).tasks['CB-0002']!.mode, 'check')

    // Explain launches an agent that writes a visual explainer (no Plannotator anywhere).
    host.respond('agent.launch', { terminalId: 'term-explain' })
    assert.deepEqual(await worker.request('finding.explain', { findingId: 'CB-0001' }), { terminalId: 'term-explain' })
    const explainPrompt = (host.callsOf('agent.launch').at(-1) as { prompt: string }).prompt
    assert.match(explainPrompt, /explain brief CB-0001 --dir/)
    assert.doesNotMatch(explainPrompt, /plannotator/i)
    // The agent publishes its spec through the CLI; the daemon reads the real code it cites.
    const spec = path.join(home, 'explainer.json')
    writeFileSync(spec, JSON.stringify({
      summary: '`JSON.parse` throws on malformed input and nothing catches it.',
      frames: [{ file: 'src/app.ts', line: 1, role: 'failure', title: 'parse without a guard' }],
      flow: { nodes: [{ id: 'a', label: 'input arrives', kind: 'start' }, { id: 'b', label: 'throws', kind: 'failure' }], edges: [{ from: 'a', to: 'b' }] },
    }))
    execFileSync(binary, ['explain', 'publish', 'CB-0001', '--dir', repo, '--file', spec])
    const explained = await worker.request('finding.get', { findingId: 'CB-0001' })
    assert.equal(explained.explainer?.frames[0]!.code[0], 'export const a = JSON.parse(input)')
    assert.equal(explained.explainer?.outputs.excalidraw, '.code-beaver/explainers/CB-0001.excalidraw')
    await worker.request('workspace.openFile', { path: explained.explainer!.outputs.excalidraw! })
    assert.deepEqual(host.callsOf('editor.open').at(-1), { workspaceId: 'w1', path: '.code-beaver/explainers/CB-0001.excalidraw' })
    await assert.rejects(worker.request('workspace.openFile', { path: '../outside.txt' }), /inside the checkout/)

    // Issue #11: actionable testing advice runs in a terminal or goes to an agent.
    const reviewId = after.reviews[0]!.id
    assert.deepEqual(await worker.request('advice.run', { reviewId, index: 1 }), { terminalId: 'term-test' })
    assert.deepEqual(host.callsOf('terminal.create').at(-1), { workspaceId: 'w1', title: 'Test: Malformed JSON is rejected', command: 'node --test test/parse.test.ts' })
    await assert.rejects(worker.request('advice.run', { reviewId, index: 0 }), /no command/)
    host.respond('agent.launch', { terminalId: 'term-tests' })
    assert.deepEqual(await worker.request('advice.dispatch', { reviewId }), { terminalId: 'term-tests', count: 1 })
    assert.match((host.callsOf('agent.launch').at(-1) as { prompt: string }).prompt, /node --test test\/parse.test.ts/)

    // The exact patch: preview, then apply what was previewed; the finding becomes fixed.
    const current = await worker.request('workspace.state')
    const patch = await worker.request('finding.patchPreview', { findingId: 'CB-0001' })
    assert.deepEqual(patch.files.map((f) => f.file), ['src/app.ts'])
    const applied = await worker.request('finding.patchApply', { findingId: 'CB-0001', expectedVersion: v('CB-0001', current), diffHash: patch.diffHash, files: patch.files })
    assert.equal(applied.status, 'applied')
    assert.equal(readFileSync(path.join(repo, 'src/app.ts'), 'utf8'), 'export const a = safeParse(input)\n')
    assert.equal((await worker.request('workspace.state')).findings.find((f) => f.id === 'CB-0001')!.state, 'fixed')

    const resolved = await worker.request('finding.resolve', { findings: [{ findingId: 'CB-0002', expectedVersion: v('CB-0002', await worker.request('workspace.state')) }] })
    assert.equal(resolved.results[0]!.resolved, true)
    assert.ok(worker.posts.some((p) => p.event === 'state.changed'), 'the daemon pushes state.changed to the panel')

    // The default reviewer is the person's choice, kept in Orca's plugin settings.
    assert.deepEqual((await worker.request('agents.setDefault', { agent: 'opencode' })).agents[0], 'opencode')
    assert.equal(host.data().settings.defaultReviewer, 'opencode')
    await assert.rejects(worker.request('agents.setDefault', { agent: 'nope' }), /Unknown agent/)

    // Commands: the summary, the next open finding, and a review of uncommitted changes.
    assert.match(String(await worker.command('code-beaver.open')), /main: 0 open findings/)
    assert.deepEqual(worker.posts.at(-1), { event: 'navigate', payload: { to: 'home' } })
    assert.equal(await worker.command('code-beaver.nextFinding'), 'No open Code Beaver findings in this checkout.')
    writeFileSync(path.join(repo, 'src/app.ts'), 'export const a = safeParse(input) as number\n')
    // src/app.ts and the report exported above.
    assert.match(String(await worker.command('code-beaver.reviewUncommitted')), /Review of 2 uncommitted files sent to opencode/)
    await eventually(async () => (await worker.request('workspace.state')).requests.some((r) => r.status === 'running'), 'the companion runs it')
    const reviewing = (await worker.request('workspace.state')).requests.find((r) => r.status === 'running')!
    // The reviewer's session ends without publishing; the companion reports it: announced once.
    await companion.call('review.ended', { directory: repo, requestId: reviewing.id, reason: 'finished' })
    await eventually(() => host.callsOf('notifications.show').filter((n) => /ended without publishing/.test((n as { title: string }).title)).length === 1, 'a reviewer ending without publishing is announced')
    await new Promise((r) => setTimeout(r, 100))
    assert.equal(host.callsOf('notifications.show').filter((n) => /ended without publishing/.test((n as { title: string }).title)).length, 1, 'only once')
    assert.match(String(await worker.command('code-beaver.newReview')), /New review/)
    assert.deepEqual(worker.posts.at(-1), { event: 'navigate', payload: { to: 'launch' } })
    assert.deepEqual(worker.refusals, [])

    // Orca focuses another project: terminal changes alone do not switch, a new workspace does.
    const before = worker.posts.filter((p) => p.event === 'workspace.focused').length
    await worker.emit('workspace.changed', { context: { workspaceId: 'w1', branch: 'main', displayName: 'repo', terminals: [{ id: 't' }] } })
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(worker.posts.filter((p) => p.event === 'workspace.focused').length, before, 'same workspace: no switch')
    const other = repository()
    host.respond('workspace.readContext', { workspaceId: 'w2', branch: 'main', displayName: 'other', terminals: [] })
    host.respond('workspace.list', { workspaces: [{ id: 'w2', kind: 'worktree', name: 'other', projectId: 'p2', path: other, branch: 'main', hostId: 'local' }], truncated: false })
    await worker.emit('workspace.changed', { context: { workspaceId: 'w2', branch: 'main', displayName: 'other', terminals: [] } })
    await eventually(() => worker.posts.some((p) => p.event === 'workspace.focused' && (p.payload as { workspaceId: string }).workspaceId === 'w2'), 'the panel is told about the new project')
    assert.equal((await worker.request('workspace.state')).findings.length, 0, 'the new project has its own, empty, findings')
    companion.close()
  } finally {
    await worker.deactivate()
    try {
      execFileSync(binary, ['stop'], { env: { ...process.env, CODE_BEAVER_HOME: home } })
    } catch {
      /* already stopped */
    }
    rmSync(home, { recursive: true, force: true })
    rmSync(repo, { recursive: true, force: true })
  }
})

test('the shared install location comes right after the Daemon path setting, before any bundled copy', () => {
  const env = { HOME: '/home/u', PATH: '/usr/bin' }
  const list = main.daemonCandidates('/plugins/cb/src', env)
  assert.equal(list[0], '/home/u/.code-beaver/bin/code-beaver')
  assert.ok(list.indexOf('/plugins/cb/bin/code-beaver') > 0)
  assert.equal(main.daemonCandidates('/plugins/cb/src', env, '/custom/code-beaver')[0], '/custom/code-beaver')
  assert.equal(main.daemonCandidates('/plugins/cb/src', env, '/custom/code-beaver')[1], '/home/u/.code-beaver/bin/code-beaver')
  assert.equal(main.daemonCandidates('/x', { ...env, CODE_BEAVER_HOME: '/opt/cb' })[0], '/opt/cb/bin/code-beaver')
})
