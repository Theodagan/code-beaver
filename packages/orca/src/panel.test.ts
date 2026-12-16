// The panel's behaviour, headless: the reviews → findings hierarchy, navigation, in-place
// confirmation, stale writes, the debounced preview, Select mode and capability-gated actions.
import { assert, hostError, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel.tsx'
import { base, busy, misc, overlapping, requests } from './panel.check.ts'
import type { WorkspaceState } from './protocol.ts'

const settle = async (p: { settled(): Promise<void> }, ms = 0) => {
  if (ms) await new Promise((r) => setTimeout(r, ms))
  await p.settled()
}

function host(state: WorkspaceState, extra: Record<string, unknown> = {}, files = 3) {
  return mockHost({ requests: { ...requests({ state, files }), ...extra } as never })
}

test('a finding reported by two reviews shows once, under the newest, "also in" the other', async () => {
  const p = await mount(panel, { host: host(overlapping) })
  await settle(p)
  const lists = p.findAll({ type: 'List' }).map((l) => l.label)
  assert.deepEqual(lists, ['Open findings of cheery-ibis', 'Open findings of brisk-otter'])
  const rows = p.findAll({ type: 'ListItem' })
  assert.equal(rows.filter((r) => /CB-0002/.test(String(r.props.description))).length, 1)
  const shared = rows.find((r) => /CB-0002/.test(String(r.props.description)))!
  assert.match(String(shared.props.description), /also in brisk-otter/)
  assert.ok(p.find({ label: /Show 1 closed/ }) ?? p.find({ text: 'Show 1 closed' }), 'the ignored finding hides behind "Show 1 closed"')
  assert.deepEqual(p.errors, [])
  await p.unmount()
})

test('findings of dissolved reviews live in Misc', async () => {
  const p = await mount(panel, { host: host(misc) })
  await settle(p)
  assert.ok(p.find({ type: 'Collapsible', label: /^Misc · 1 open/ }), p.summary().join('\n'))
  assert.equal(p.findAll({ type: 'ListItem' }).length, 1, 'only the open one shows; the deferred one is behind Show closed')
  await p.unmount()
})

test('opening a finding walks its section with Previous/Next and Back returns home', async () => {
  const p = await mount(panel, { host: host(busy) })
  await settle(p)
  await p.press({ type: 'ListItem', text: /Unwrap on None panics/ })
  await settle(p)
  assert.ok(p.find({ type: 'Heading', text: 'Unwrap on None panics' }), p.summary().join('\n'))
  assert.ok(p.find({ text: '1/3' }))
  await p.press({ type: 'IconButton', label: 'Next finding' })
  await settle(p)
  assert.ok(p.find({ type: 'Heading', text: 'Retry receipt is dropped on epoch mismatch' }))
  await p.press({ type: 'IconButton', label: 'Previous finding' })
  await p.press({ type: 'IconButton', label: 'Previous finding' })
  await settle(p)
  assert.ok(p.find({ type: 'Heading', text: 'Unused import' }), 'Previous wraps around')
  await p.press({ type: 'Button', text: 'Back' })
  await settle(p)
  assert.ok(p.find({ type: 'Heading', text: 'Code Beaver' }))
  await p.unmount()
})

test('focusing another project in Orca swaps the panel to that project, without a refresh', async () => {
  let project = requests({ state: busy, files: 3 }) as Record<string, unknown>
  const live = Object.fromEntries(Object.keys(project).map((key) => [key, (input: unknown) => {
    const handler = project[key]
    return typeof handler === 'function' ? (handler as (i: unknown) => unknown)(input) : handler
  }]))
  const p = await mount(panel, { host: mockHost({ requests: live as never }) })
  await settle(p)
  await p.press({ type: 'ListItem', text: /Unwrap on None panics/ })
  await settle(p)
  assert.ok(p.find({ type: 'Heading', text: 'Unwrap on None panics' }))
  project = requests({ state: misc, files: 3 }) as Record<string, unknown>
  await p.post('workspace.focused', { workspaceId: 'w2' })
  await settle(p)
  assert.ok(p.find({ type: 'Heading', text: 'Code Beaver' }), p.summary().join('\n'))
  assert.ok(p.find({ type: 'Collapsible', label: /^Misc · 1 open/ }), p.summary().join('\n'))
  assert.deepEqual(p.errors, [])
  await p.unmount()
})

test('destructive actions confirm in place, never in a modal', async () => {
  const manage: unknown[] = []
  const p = await mount(panel, { host: host(busy, { 'review.manage': (input: unknown) => (manage.push(input), {}) }) })
  await settle(p)
  await p.press({ type: 'IconButton', label: 'Dissolve cheery-ibis (its findings stay)' })
  assert.equal(manage.length, 0, 'the first press only arms the button')
  assert.ok(p.find({ type: 'Button', text: 'Confirm dissolve' }))
  await p.press({ type: 'Button', text: 'Cancel' })
  assert.equal(p.find({ type: 'Button', text: 'Confirm dissolve' }), null)
  await p.press({ type: 'IconButton', label: 'Dissolve cheery-ibis (its findings stay)' })
  await p.press({ type: 'Button', text: 'Confirm dissolve' })
  await settle(p)
  assert.deepEqual(manage, [{ reviewId: 'review-1', expectedRevision: 3, dissolve: true }])
  await p.unmount()
})

test('a stale write refreshes the panel and says why', async () => {
  let loads = 0
  const p = await mount(panel, {
    host: host(busy, {
      'workspace.state': () => (loads++, busy),
      'finding.resolve': () => {
        throw hostError('action_failed', 'Finding changed; refresh before resolving')
      },
    }),
  })
  await settle(p)
  await p.press({ type: 'ListItem', text: /Unwrap on None panics/ })
  await settle(p)
  const before = loads
  await p.press({ type: 'IconButton', label: 'Mark resolved' })
  await settle(p)
  assert.ok(loads > before, 'the state was fetched again')
  assert.ok(p.find({ type: 'Callout', label: 'Refreshed' }) ?? p.summary().some((l) => /Refreshed/.test(l)), p.summary().join('\n'))
  await p.unmount()
})

test('New review previews after typing stops, and unticking a file narrows the review', async () => {
  const previews: unknown[] = []
  const starts: Record<string, unknown>[] = []
  const p = await mount(panel, {
    host: host(base, {
      'review.preview': (input: { paths?: string[] }) => {
        previews.push(input)
        const files = ['src/a.rs', 'src/b.rs'].filter((f) => !input.paths || input.paths.includes(f))
        return { sourceFingerprint: `fp-${files.join(',')}`, changedFiles: files, baseRef: 'origin/main', files: files.map((path) => ({ path, added: 1, removed: 0 })) }
      },
      'review.start': (input: Record<string, unknown>) => (starts.push(input), { requestId: 'r1', status: 'running' }),
    }),
  })
  await settle(p)
  await p.press({ type: 'Button', text: 'Review' })
  await settle(p, 450)
  assert.equal(p.findAll({ type: 'Checkbox' }).length, 2, p.summary().join('\n'))
  await p.toggle({ type: 'Checkbox', label: 'src/b.rs' })
  await settle(p, 300)
  await p.press({ type: 'Button', text: 'Start review' })
  await settle(p)
  assert.deepEqual(starts[0]!.paths, ['src/a.rs'])
  assert.equal(starts[0]!.expectedFingerprint, 'fp-src/a.rs', 'Start carries the fingerprint of exactly what was previewed')
  assert.equal(starts[0]!.host, 'opencode')
  assert.equal(starts[0]!.agent, 'Sherlock', 'the bundled reviewer comes first')
  assert.equal(starts[0]!.intoSession, undefined, 'a new session by default')
  assert.ok(p.find({ type: 'Heading', text: 'Code Beaver' }), 'back home after starting')
  await p.unmount()
})

test('a review dock sends its open findings, or the ticked ones, with their exact prompt', async () => {
  const sent: Record<string, unknown>[] = []
  const p = await mount(panel, {
    host: host(busy, {
      'dispatch.send': (input: Record<string, unknown>) => (sent.push(input), { launched: 1, started: [{ findingIds: ['CB-0001', 'CB-0003'], title: 'Plan 2 findings', terminalId: 't9' }], failed: [] }),
    }),
  })
  await settle(p)
  assert.ok(p.find({ type: 'IconButton', label: 'Dispatch 3 open' }), 'folded, the dock offers every open finding')
  await p.press({ type: 'IconButton', label: 'Select findings of cheery-ibis' })
  await p.toggle({ type: 'Checkbox', label: 'CB-0001 · High' })
  await p.toggle({ type: 'Checkbox', label: 'CB-0003 · Low' })
  await p.press({ type: 'IconButton', label: 'Dispatch 2 selected' })
  await p.press({ type: 'Button', text: 'Plan' })
  await p.press({ type: 'IconButton', label: 'Exact prompt' })
  await settle(p)
  assert.ok(p.find({ type: 'CodeView' }), 'the exact prompt is shown')
  assert.ok(p.find({ type: 'Badge', text: '✎ 1 steered' }) === null, 'neither ticked finding is steered')
  await p.press({ type: 'Button', text: 'Send 2 → claude' })
  await settle(p)
  assert.equal(sent[0]!.mode, 'plan')
  assert.deepEqual(sent[0]!.ids, ['CB-0001', 'CB-0003'])
  assert.ok(p.find({ type: 'Callout', text: /1 agent started/ }), p.summary().join('\n'))
  assert.equal(p.find({ type: 'Checkbox' }), null, 'sending leaves Select mode')
  await p.unmount()
})

test("a finding's dock sends it alone, and a running agent takes the dock's place", async () => {
  const sent: Record<string, unknown>[] = []
  const p = await mount(panel, {
    host: host(busy, {
      'dispatch.send': (input: Record<string, unknown>) => (sent.push(input), { launched: 1, started: [{ findingIds: ['CB-0001'], title: 'Check CB-0001', terminalId: 't9' }], failed: [] }),
    }),
  })
  await settle(p)
  await p.post('navigate', { to: 'finding', findingId: 'CB-0001' })
  await settle(p)
  await p.press({ type: 'IconButton', label: 'Dispatch CB-0001' })
  assert.equal(p.find({ type: 'Button', text: 'Plan' })?.disabled, true, 'a plan needs several findings')
  assert.equal(p.find({ type: 'Button', text: 'Steered' })?.disabled, true, 'no steering saved yet')
  await p.press({ type: 'Button', text: 'Check' })
  await p.press({ type: 'Button', text: 'Check → claude' })
  await settle(p)
  assert.deepEqual(sent[0]!.ids, ['CB-0001'])
  assert.equal(sent[0]!.mode, 'check')
  await p.post('navigate', { to: 'finding', findingId: 'CB-0002' })
  await settle(p)
  assert.ok(p.find({ type: 'Spinner', label: 'Fixing' }), p.summary().join('\n'))
  assert.ok(p.find({ type: 'IconButton', label: 'Stop the agent' }))
  assert.equal(p.find({ type: 'Button', text: /→/ }), null)
  await p.unmount()
})

test('the card dropdown checks findings and toggles logs; Fix includes steering', async () => {
  const explained: unknown[] = []
  const p = await mount(panel, { host: host(busy, { 'finding.explain': (input: unknown) => (explained.push(input), { terminalId: 't' }) }) })
  await settle(p)
  await p.press({ type: 'ListItem', text: /Unwrap on None panics/ })
  await settle(p)
  assert.equal(p.find({ type: 'IconButton', label: /^Check if still present/ }), null)
  assert.ok(p.find({ type: 'IconButton', label: 'Ignore' }))
  assert.ok(p.find({ type: 'IconButton', label: 'Defer to issue' }))
  assert.deepEqual(p.find({ type: 'Select', label: 'More actions' })?.props.options, [
    { value: 'check', label: 'Check if still present' }, { value: 'logs', label: 'Show logs' },
    { value: 'copy', label: 'Copy' }, { value: 'explain', label: 'Explain' },
  ])
  assert.equal(p.find({ type: 'List', label: 'Log tab' }), null)
  assert.equal(p.find({ type: 'Collapsible', label: 'Logs' })?.props.open, false)
  await p.select({ type: 'Select', label: 'More actions' }, 'logs')
  assert.equal(p.find({ type: 'Collapsible', label: 'Logs' })?.props.open, true)
  await p.select({ type: 'Select', label: 'More actions' }, 'logs')
  assert.equal(p.find({ type: 'Collapsible', label: 'Logs' })?.props.open, false)
  await p.select({ type: 'Select', label: 'More actions' }, 'check')
  await settle(p)
  assert.ok(p.find({ type: 'Button', text: 'Check → claude' }), 'Check opens the dispatch dock in assessment mode')
  await p.select({ type: 'Select', label: 'More actions' }, 'copy')
  assert.match(String(p.valueOf({ type: 'Textarea', label: 'Select and copy' })), /^## CB-0001 · High · Unwrap on None panics/)
  await p.press({ type: 'ListItem', text: 'Fix' })
  assert.ok(p.find({ type: 'Textarea', label: 'Your steering' }))
  assert.ok(p.find({ type: 'Button', text: 'Start from this' }))
  assert.equal(p.find({ type: 'List', label: 'Steer tab' }), null)
  assert.equal(p.find({ type: 'List', label: 'Explain tab' }), null)
  // No explainer yet: Explain opens the Code card and starts an agent.
  await p.select({ type: 'Select', label: 'More actions' }, 'explain')
  await settle(p)
  assert.deepEqual(explained, [{ findingId: 'CB-0001' }])
  assert.equal(p.find({ type: 'ListItem', text: 'Code' })?.props.current, true, 'Code contains the explanation')
  assert.equal(p.find({ type: 'Collapsible', label: 'Explanation' })?.props.open, true)
  assert.ok(p.find({ type: 'Heading', text: 'Let the beaver draw it' }))
  await p.unmount()
})

test('a published explainer shows the call path with real code, the flow and its files', async () => {
  const opened: unknown[] = []
  const p = await mount(panel, { host: host(busy, { 'workspace.openFile': (input: unknown) => (opened.push(input), { opened: true }) }) })
  await settle(p)
  await p.post('navigate', { to: 'finding', findingId: 'CB-0002' })
  await settle(p)
  assert.equal(p.find({ type: 'Collapsible', label: 'Explanation' }), null, 'Problem has no explanation card')
  await p.press({ type: 'ListItem', text: 'Code' })
  assert.equal(p.find({ type: 'Collapsible', label: 'Explanation' })?.props.open, false)
  await p.select({ type: 'Select', label: 'More actions' }, 'explain')
  const code = p.findAll({ type: 'CodeView' }).map((c) => String(c.props.code))
  assert.ok(code.some((c) => c.includes('▶88 │')), code.join('\n---\n'))
  assert.ok(p.find({ type: 'Tree', label: 'Flowchart' }))
  assert.deepEqual(p.expandedOf({ type: 'Tree', label: 'Flowchart' }).length, 3)
  await p.press({ type: 'IconButton', label: 'Open the diagram board (Excalidraw)' })
  assert.deepEqual(opened, [{ path: '.code-beaver/explainers/CB-0002.excalidraw' }])
  await p.unmount()
})

test('testing advice runs commands and dispatches checks, one or all', async () => {
  const runs: unknown[] = []
  const sent: unknown[] = []
  const p = await mount(panel, {
    host: host(busy, {
      'advice.run': (input: unknown) => (runs.push(input), { terminalId: 't1' }),
      'advice.dispatch': (input: { indexes?: number[] }) => (sent.push(input), { terminalId: 't2', count: input.indexes?.length ?? 2 }),
    }),
  })
  await settle(p)
  await p.press({ type: 'IconButton', label: 'Open review cheery-ibis' })
  await settle(p)
  await p.press({ type: 'IconButton', label: 'Run: cargo test parse' })
  assert.deepEqual(runs, [{ reviewId: 'review-1', index: 1 }])
  await p.press({ type: 'Button', text: 'Dispatch all 2' })
  await settle(p)
  assert.deepEqual(sent, [{ reviewId: 'review-1' }])
  assert.ok(p.find({ type: 'Callout', text: /2 checks sent to an agent/ }), p.summary().join('\n'))
  await p.unmount()
})

test('the worker can send the panel to a finding (commands, status bar)', async () => {
  const p = await mount(panel, { host: host(busy) })
  await settle(p)
  await p.post('navigate', { to: 'finding', findingId: 'CB-0002' })
  await settle(p)
  assert.ok(p.find({ type: 'Heading', text: 'Retry receipt is dropped on epoch mismatch' }), p.summary().join('\n'))
  await p.post('navigate', { to: 'home' })
  await settle(p)
  assert.ok(p.find({ type: 'Heading', text: 'Code Beaver' }))
  await p.unmount()
})

test('a section can be renamed from its menu, and stays open or closed as the person left it', async () => {
  const manage: unknown[] = []
  const p = await mount(panel, { host: host(busy, { 'review.manage': (input: unknown) => (manage.push(input), {}) }) })
  await settle(p)
  await p.press({ type: 'IconButton', label: 'Rename cheery-ibis' })
  await p.type({ type: 'Input', label: 'New name (Enter to save)' }, 'auth pass', { replace: true, submit: true })
  await settle(p)
  assert.deepEqual(manage, [{ reviewId: 'review-1', expectedRevision: 3, name: 'auth pass' }])
  await p.toggle({ type: 'Collapsible', label: /^cheery-ibis/ })
  assert.equal(p.findAll({ type: 'ListItem' }).length, 0, 'closed by the person')
  await p.post('navigate', { to: 'finding', findingId: 'CB-0001' })
  await settle(p)
  await p.press({ type: 'Button', text: 'Back' })
  await settle(p)
  assert.equal(p.findAll({ type: 'ListItem' }).length, 0, 'still closed after visiting a finding')
  await p.unmount()
})

test('reviews need a companion; the person picks the model and a new or existing session', async () => {
  const none = await mount(panel, { host: host({ ...base, companions: [] }) })
  await settle(none)
  await none.press({ type: 'Button', text: 'Review' })
  await settle(none, 450)
  assert.ok(none.find({ type: 'Callout', label: 'No reviewer available' }), none.summary().join('\n'))
  assert.equal(none.find({ type: 'Button', text: 'Start review' })?.disabled, true)
  await none.unmount()

  const starts: Record<string, unknown>[] = []
  const p = await mount(panel, {
    host: host(base, { 'review.start': (input: Record<string, unknown>) => (starts.push(input), { requestId: 'r1', status: 'queued' }) }),
  })
  await settle(p)
  await p.press({ type: 'Button', text: 'Review' })
  await settle(p, 450)
  const runIn = p.find({ type: 'Select', label: 'Run in' })!
  const options = runIn.props.options as { value: string; label: string; disabled?: boolean }[]
  assert.deepEqual(options.map((o) => [o.value, !!o.disabled]), [['(new session)', false], ['ses_1', false], ['ses_2', true]], 'a busy session cannot be chosen')
  await p.select({ type: 'Select', label: 'Run in' }, 'ses_1')
  await p.type({ type: 'Input', label: 'Model (optional)' }, 'anthropic/claude-sonnet')
  await p.press({ type: 'Button', text: 'Start review' })
  await settle(p)
  assert.equal(starts[0]!.intoSession, 'ses_1')
  assert.equal(starts[0]!.model, 'anthropic/claude-sonnet')
  assert.ok(p.find({ type: 'Callout', text: /Sent to opencode/ }), p.summary().join('\n'))
  await p.unmount()
})

test('running reviews say where they stand and open their opencode session on click', async () => {
  const opened: unknown[] = []
  const p = await mount(panel, { host: host(busy, { 'session.open': (input: unknown) => (opened.push(input), {}) }) })
  await settle(p)
  assert.ok(p.find({ text: /Waiting for opencode/ }), 'a queued review waits for its companion')
  await p.press({ type: 'IconButton', label: "Open the reviewer's session" })
  assert.deepEqual(opened, [{ sessionId: 'ses_9' }])
  await p.unmount()
})
