// The Code Beaver panel: one scrolling view where reviews own their findings (findings of
// dissolved or expired reviews sit in Misc), with detail views over it. Every view reads the
// daemon's state through the worker; every write carries the version, revision or epoch it was
// based on, so a stale click is refused, the panel refreshes and says why.
// Views: home · finding · review · new review · settings. Dispatch is a dock inside home and finding.
import {
  atom, derived, plugin, read, set, update,
  Stack, Row, Box, Heading, Text, Button, IconButton, Callout, List, ListItem, EmptyState, KeyValue,
  Collapsible, Textarea, Select, Switch, Input, Separator, Checkbox, Badge, Markdown, Link,
  CodeView, RelativeTime, Progress, Spinner, Skeleton, Image, Tree,
} from 'orca'
import type { IconName, OrcaNode } from 'orca'
import type {
  DispatchMode, ExportLanguage, FindingDetail, FindingRow, Launch, LineHistory, Navigate, PatchPreview,
  PreviewResult, RequestRow, ReviewDetail, ReviewRow, Scope, TaskRow, WorkspaceState, ExplainerFrame, ExplainerSpec,
  TestingAdvice,
} from './protocol.ts'
import './protocol.ts'

type Route = 'home' | 'finding' | 'review' | 'launch' | 'settings'
type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

// Where the person is survives closing the panel (per workspace).
const route = atom<Route>('route', 'home', { persist: 'workspace' })
const findingId = atom<string | null>('findingId', null, { persist: 'workspace' })
const reviewId = atom<string | null>('reviewId', null, { persist: 'workspace' })
/** The finding ids Previous/Next walk through: the section a finding was opened from. */
const navIds = atom<readonly string[]>('navIds', [], { persist: 'workspace' })

const state = atom<WorkspaceState | null>(null)
const loadError = atom<string | null>(null)
const busy = atom(false)
const notice = atom<{ tone: Tone; text: string } | null>(null)
/** The destructive button currently asking "Confirm …" in place. */
const confirming = atom<string | null>(null)
/** The section or finding whose ⋯ actions are shown. */
const menu = atom<string | null>(null)
const showClosed = atom<Record<string, boolean>>({})
/** Sections the person opened or closed; the rest follow "open when something is open". */
const expanded = atom<Record<string, boolean>>({})
const renaming = atom<string | null>(null)
const selecting = atom<string | null>(null)
const selected = atom<readonly string[]>([])

const finding = atom<FindingDetail | null>(null)
const findingError = atom<string | null>(null)
const findingTab = atom('problem')
const steering = atom('')
const lineHistory = atom<LineHistory | null>(null)
const patchPreview = atom<PatchPreview | null>(null)
const copyOpen = atom(false)
const logsOpen = atom(false)
const explanationOpen = atom(false)

const review = atom<ReviewDetail | null>(null)
const reviewError = atom<string | null>(null)
const exportLanguage = atom<ExportLanguage>('en')

type LaunchForm = {
  scope: Scope; base: string; range: string; name: string; instructions: string
  /** `host:agent`, e.g. `opencode:Sherlock`; empty picks the companion's default. */
  reviewer: string; model: string
  /** An existing companion session id, or empty for a new session. */
  into: string
}
const launch = atom<LaunchForm>({ scope: 'all-vs-base', base: '', range: '', name: '', instructions: '', reviewer: '', model: '', into: '' })
const refs = atom<{ name: string; kind: string; default?: boolean }[] | null>(null)
const preview = atom<PreviewResult | null>(null)
const previewError = atom<string | null>(null)
const previewing = atom(false)
/** Files the person kept from the preview; null keeps them all. */
const paths = atom<readonly string[] | null>(null)
/** The fingerprint of the exact selection last previewed, and what it was previewed for. */
const fingerprint = atom<{ key: string; value: string } | null>(null)

/** What every dispatch dock sends with: one choice of agent, model and worktree for all of them. */
const dispatchForm = atom<{ agent: string; newWorktree: boolean; model: string }>({ agent: '', newWorktree: false, model: '' })

const daemonInfo = atom<Record<string, unknown> | null>(null)
const inventory = atom<{ token: string; checkoutFindings: number; checkoutReviews: number; blocked: boolean; deletionScope: string } | null>(null)

// ---- derived: the hierarchy ---------------------------------------------------------------------

const SEVERITY_RANK: Record<string, number> = { High: 0, Medium: 1, Low: 2 }
const byPriority = (a: FindingRow, b: FindingRow) =>
  (SEVERITY_RANK[a.severity] ?? 3) - (SEVERITY_RANK[b.severity] ?? 3) || a.id.localeCompare(b.id)

type Section = { key: string; review: ReviewRow | null; open: FindingRow[]; closed: FindingRow[]; total: number }

/** Live reviews, newest first: a finding is shown once, under the newest one that reported it. */
const liveReviews = derived(() =>
  (read(state)?.reviews ?? []).filter((r) => r.available).sort((a, b) => b.createdAt - a.createdAt),
)
const owners = (f: FindingRow, reviews: readonly ReviewRow[]) => reviews.filter((r) => r.findingIds.includes(f.id) || f.reviewIds.includes(r.id))

const sections = derived((): Section[] => {
  const s = read(state)
  if (!s) return []
  const live = read(liveReviews)
  const home = new Map<string, FindingRow[]>()
  for (const f of s.findings) {
    const key = owners(f, live)[0]?.id ?? 'misc'
    home.set(key, [...(home.get(key) ?? []), f])
  }
  const make = (key: string, r: ReviewRow | null): Section => {
    const list = home.get(key) ?? []
    return {
      key,
      review: r,
      open: list.filter((f) => f.state === 'open').sort(byPriority),
      closed: list.filter((f) => f.state !== 'open').sort(byPriority),
      total: r ? r.findingIds.length : list.length,
    }
  }
  const out = live.map((r) => make(r.id, r))
  if (home.get('misc')?.length) out.push(make('misc', null))
  return out
})

const openFindings = derived(() => (read(state)?.findings ?? []).filter((f) => f.state === 'open'))
const activeRequests = derived(() => (read(state)?.requests ?? []).filter((r) => ['queued', 'running', 'uncertain'].includes(r.status)))
const runningTasks = derived(() =>
  Object.entries(read(state)?.tasks ?? {}).filter(([, t]) => t.state === 'running' || t.state === 'pending'),
)

// ---- helpers ------------------------------------------------------------------------------------

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const STALE = /changed|refresh|was reset|try again/i

/** Runs a worker request with the busy flag and a notice; a stale write refreshes and says why. */
async function call<T>(work: () => Promise<T>, success?: string): Promise<T | undefined> {
  set(busy, true)
  set(notice, null)
  try {
    const result = await work()
    if (success) set(notice, { tone: 'success', text: success })
    return result
  } catch (error) {
    const text = message(error)
    if (STALE.test(text)) {
      await refresh()
      set(notice, { tone: 'warning', text: `${text} The panel has refreshed: check it and try again.` })
    } else {
      set(notice, { tone: 'danger', text })
    }
    return undefined
  } finally {
    set(busy, false)
  }
}

async function refresh(): Promise<void> {
  try {
    set(state, await plugin.request('workspace.state'))
    set(loadError, null)
  } catch (error) {
    set(loadError, message(error))
  }
  const current = read(route)
  const id = read(findingId)
  if (current === 'finding' && id) await loadFinding(id)
  const rid = read(reviewId)
  if (current === 'review' && rid) await loadReview(rid)
}

/** The focused Orca workspace changed: forget the previous project's data, then load the new one's. */
async function switchWorkspace(): Promise<void> {
  set(state, null)
  set(finding, null)
  set(review, null)
  set(findingError, null)
  set(reviewError, null)
  set(notice, null)
  set(menu, null)
  set(selecting, null)
  set(selected, [])
  set(confirming, null)
  set(renaming, null)
  set(copyOpen, false)
  set(logsOpen, false)
  set(explanationOpen, false)
  set(lineHistory, null)
  set(patchPreview, null)
  set(docks, {})
  set(dockPrompts, {})
  set(dockSent, {})
  // Ids repeat across projects (CB-0001 everywhere): start the new project from its home.
  set(findingId, null)
  set(reviewId, null)
  set(navIds, [])
  go('home')
  await refresh()
}

async function loadFinding(id: string) {
  try {
    const detail = await plugin.request('finding.get', { findingId: id })
    const previous = read(finding)
    // Unsaved steering survives a refresh of the same finding.
    const editing = previous?.id === id && read(steering) !== (previous.directive?.text ?? '')
    set(finding, detail)
    set(findingError, null)
    if (!editing) set(steering, detail.directive?.text ?? '')
  } catch (error) {
    set(findingError, message(error))
  }
}

async function loadReview(id: string) {
  try {
    set(review, await plugin.request('review.get', { reviewId: id }))
    set(reviewError, null)
  } catch (error) {
    set(reviewError, message(error))
  }
}

function go(to: Route) {
  set(route, to)
  set(confirming, null)
  set(menu, null)
  set(notice, null)
}

async function openFinding(id: string, within?: readonly string[]) {
  if (within) set(navIds, within)
  set(findingId, id)
  set(finding, null)
  set(findingError, null)
  set(lineHistory, null)
  set(patchPreview, null)
  set(copyOpen, false)
  set(logsOpen, false)
  set(explanationOpen, false)
  set(findingTab, 'problem')
  go('finding')
  await loadFinding(id)
}

async function openReview(id: string) {
  set(reviewId, id)
  set(review, null)
  set(reviewError, null)
  go('review')
  await loadReview(id)
}

function openLaunch() {
  set(preview, null)
  set(previewError, null)
  set(paths, null)
  set(fingerprint, null)
  go('launch')
  void loadRefs()
  schedulePreview()
}

async function openSettings() {
  set(inventory, null)
  go('settings')
  void loadRefs()
  try {
    set(daemonInfo, await plugin.request('daemon.status'))
  } catch (error) {
    set(daemonInfo, { error: message(error) })
  }
}

async function loadRefs() {
  if (read(refs)) return
  try {
    set(refs, (await plugin.request('review.refs', {})).refs)
  } catch {
    set(refs, [])
  }
}

function navigate(to: Navigate) {
  if (to.to === 'finding') void openFinding(to.findingId, read(openFindings).slice().sort(byPriority).map((f) => f.id))
  else if (to.to === 'launch') openLaunch()
  else go('home')
}

export function setup(ctx: { signal: AbortSignal }): void {
  void refresh().then(() => {
    // A persisted route whose data is gone falls back to home.
    if (read(route) === 'launch') openLaunch()
    if (read(route) === 'settings') void openSettings()
  })
  const changed = plugin.on('state.changed', () => void refresh())
  // Another project was focused in Orca: drop this one's data and show the new one's.
  const switched = plugin.on('workspace.focused', () => void switchWorkspace())
  const nav = plugin.on('navigate', (to) => navigate(to))
  ctx.signal.addEventListener('abort', () => {
    changed.dispose()
    switched.dispose()
    nav.dispose()
    clearTimeout(previewTimer)
  }, { once: true })
}

/** One colour language for severity everywhere: High red, Medium amber, Low blue. */
const sevTone = (severity: string): Tone => (severity === 'High' ? 'danger' : severity === 'Medium' ? 'warning' : 'accent')
/** The opencode plugin's severity glyphs, so the two read the same. */
const SEV_GLYPH: Record<string, string> = { High: '●', Medium: '▲', Low: '◆' }
const SEVERITIES = ['High', 'Medium', 'Low'] as const
const countBySeverity = (findings: readonly FindingRow[]) =>
  Object.fromEntries(SEVERITIES.map((sev) => [sev, findings.filter((f) => f.severity === sev).length])) as Record<string, number>
/** `2● 1▲` — compact counts for titles. */
const glyphCounts = (counts: Record<string, number>) =>
  SEVERITIES.filter((sev) => counts[sev]).map((sev) => `${counts[sev]}${SEV_GLYPH[sev]}`).join(' ')
const sevIcon = (severity: string) => (severity === 'High' ? 'error' : severity === 'Medium' ? 'warning' : 'info') as 'error' | 'warning' | 'info'
const stateTone = (s: string): Tone => (s === 'fixed' ? 'success' : s === 'deferred' ? 'accent' : s === 'ignored' ? 'neutral' : 'warning')
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const branchOf = (s: WorkspaceState) => s.scope.scopeRef.replace('refs/heads/', '') || 'detached'

/** "now", "5m", "2h", "3d": a review's age in a section title (RelativeTime cannot sit in a title). */
function ago(at: number): string {
  const minutes = Math.max(0, Math.round((Date.now() - at) / 60_000))
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)}h`
  return `${Math.round(minutes / 1440)}d`
}

const countsText = (counts: Record<string, number>) => glyphCounts(counts)

const LANGUAGES: Record<string, string> = {
  rs: 'rust', ts: 'typescript', tsx: 'tsx', mts: 'typescript', cts: 'typescript', js: 'javascript', jsx: 'jsx', mjs: 'javascript',
  cjs: 'javascript', py: 'python', go: 'go', rb: 'ruby', java: 'java', kt: 'kotlin', swift: 'swift', c: 'c', h: 'c',
  cc: 'cpp', cpp: 'cpp', hpp: 'cpp', cs: 'csharp', php: 'php', sh: 'shell', bash: 'shell', zsh: 'shell', json: 'json',
  yml: 'yaml', yaml: 'yaml', toml: 'toml', md: 'markdown', html: 'html', css: 'css', scss: 'scss', sql: 'sql',
  vue: 'vue', svelte: 'svelte', ex: 'elixir', exs: 'elixir', dart: 'dart', lua: 'lua', scala: 'scala',
}
const languageOf = (file: string) => LANGUAGES[file.split('.').pop()?.toLowerCase() ?? ''] ?? 'plaintext'

function taskLabel(task: TaskRow | undefined): string {
  if (!task) return ''
  const what = task.mode === 'check' ? 'check' : task.mode === 'plan' ? 'plan' : 'fix'
  return `${what} ${task.state === 'pending' ? 'starting' : task.state}`
}

function taskTone(task: TaskRow): Tone {
  return task.state === 'failed' ? 'danger' : task.state === 'done' ? 'success' : task.state === 'cancelled' ? 'neutral' : 'accent'
}

const ASSESSED: Record<string, { text: string; tone: Tone }> = {
  present: { text: 'still present', tone: 'warning' },
  absent: { text: 'no longer present', tone: 'success' },
  unknown: { text: 'check inconclusive', tone: 'neutral' },
}

/** The status part of a finding row: fix progress, deferral, agent check, other reviews. */
function rowStatus(f: FindingRow, sectionKey: string): string {
  const s = read(state)
  const task = s?.tasks[f.id]
  const also = owners(f, read(liveReviews)).filter((r) => r.id !== sectionKey).map((r) => r.name ?? r.id)
  return [
    f.state !== 'open' ? f.state : '',
    task && task.state !== 'cancelled' ? taskLabel(task) : '',
    f.assessment ? ASSESSED[f.assessment.outcome]?.text ?? '' : '',
    f.fixChoice === 'steering' ? 'steered' : '',
    f.hasPatch && f.state === 'open' ? 'patch' : '',
    also.length ? `also in ${also.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

// ---- shared pieces ------------------------------------------------------------------------------

function Notice(): OrcaNode {
  const n = read(notice)
  if (!n) return null
  const title = n.tone === 'danger' ? 'Error' : n.tone === 'success' ? 'Done' : n.tone === 'warning' ? 'Refreshed' : 'Note'
  return <Callout tone={n.tone} title={title}>{n.text}</Callout>
}

/** The High / Medium / Low split as one bar, in the severity colours. */
function SeverityBar(props: { counts: Record<string, number> }): OrcaNode {
  const present = SEVERITIES.filter((sev) => (props.counts[sev] ?? 0) > 0)
  const total = present.reduce((sum, sev) => sum + props.counts[sev]!, 0)
  if (total === 0) return null
  let left = 100
  return (
    <Box direction="row" gap="none" height={6} radius="full" background="muted" width="100%">
      {present.map((sev, i) => {
        const width = i === present.length - 1 ? left : Math.max(4, Math.round((props.counts[sev]! / total) * 100))
        left -= width
        return <Box key={sev} width={`${Math.max(0, width)}%` as `${number}%`} height={6} radius="full" background={sevTone(sev)} />
      })}
    </Box>
  )
}

/** Counts per severity as coloured badges with their glyph; `All clear` when there are none. */
function SeverityBadges(props: { counts: Record<string, number>; empty?: string }): OrcaNode {
  const present = SEVERITIES.filter((sev) => (props.counts[sev] ?? 0) > 0)
  if (present.length === 0) return props.empty ? <Badge tone="success">{props.empty}</Badge> : null
  return (
    <Row gap="xs" wrap align="center">
      {present.map((sev) => (
        <Badge key={sev} tone={sevTone(sev)}>{`${SEV_GLYPH[sev]} ${props.counts[sev]} ${sev}`}</Badge>
      ))}
    </Row>
  )
}

/** Code Beaver's beaver: the icon in headers, the whole animal where there is room. */
function Beaver(props: { size?: 'xs' | 'sm' | 'md' }): OrcaNode {
  const size = props.size ?? 'xs'
  return <Image src={size === 'xs' ? 'assets/beaver.png' : 'assets/beaver-full.png'} alt="" size={size} />
}

/** An icon-only destructive action that turns into "Confirm …" in place. */
function ConfirmIcon(props: {
  id: string; icon: 'delete' | 'stop' | 'check' | 'zap' | 'close'; label: string; confirm: string; onConfirm: () => unknown; disabled?: boolean
}): OrcaNode {
  if (read(confirming) !== props.id)
    return (
      <IconButton icon={props.icon} label={props.label} variant="ghost" size="sm" disabled={props.disabled || read(busy)} onPress={() => set(confirming, props.id)} />
    )
  return (
    <Row gap="xs" wrap>
      <Button size="xs" tone="danger" variant="solid" disabled={read(busy)} onPress={() => {
        set(confirming, null)
        void props.onConfirm()
      }}>{props.confirm}</Button>
      <Button size="xs" variant="ghost" onPress={() => set(confirming, null)}>Cancel</Button>
    </Row>
  )
}

/** A view's top line: Back on the left, optional controls on the right. */
function TopBar(props: { back?: () => void; children?: OrcaNode }): OrcaNode {
  return (
    <Row justify="between" align="center" gap="xs">
      <Button size="sm" variant="ghost" onPress={props.back ?? (() => go('home'))}>
        Back
      </Button>
      {props.children ?? null}
    </Row>
  )
}

/** A title that wraps instead of pushing anything out of a narrow sidebar. */
function Title(props: { text: string; level?: 2 | 3 }): OrcaNode {
  return (
    <Box minWidth={0}>
      <Heading level={props.level ?? 2}>{props.text}</Heading>
    </Box>
  )
}

/** A destructive action that turns into "Confirm …" in place, never a modal. */
function ConfirmButton(props: {
  id: string; label: string; confirm: string; onConfirm: () => unknown; icon?: 'check' | 'delete' | 'close' | 'stop'
  primary?: boolean; disabled?: boolean; size?: 'xs' | 'sm' | 'md'; onArm?: () => unknown
}): OrcaNode {
  const armed = read(confirming) === props.id
  if (!armed)
    return (
      <Button
        size={props.size}
        icon={props.icon}
        variant={props.primary ? 'solid' : 'outline'}
        disabled={props.disabled || read(busy)}
        onPress={() => {
          set(confirming, props.id)
          void props.onArm?.()
        }}
      >
        {props.label}
      </Button>
    )
  return (
    <Row gap="xs" wrap>
      <Button
        size={props.size}
        tone="danger"
        variant="solid"
        disabled={read(busy)}
        onPress={() => {
          set(confirming, null)
          void props.onConfirm()
        }}
      >
        {props.confirm}
      </Button>
      <Button size={props.size} variant="ghost" onPress={() => set(confirming, null)}>
        Cancel
      </Button>
    </Row>
  )
}

/** A finding as two lines plus meta: title, then ID · severity · location · status. */
function FindingRows(props: { findings: FindingRow[]; sectionKey: string; nav: readonly string[]; label: string }): OrcaNode {
  if (props.findings.length === 0) return null
  return (
    <List label={props.label}>
      {props.findings.map((f) => {
        const status = rowStatus(f, props.sectionKey)
        return (
          <ListItem
            key={f.id}
            icon={sevIcon(f.severity)}
            title={f.title}
            description={`${f.id} · ${f.severity} · ${f.file}:${f.line}${status ? ` · ${status}` : ''}`}
            onPress={() => void openFinding(f.id, props.nav)}
          />
        )
      })}
    </List>
  )
}

/** In Select mode each open row becomes a checkbox. */
function SelectRows(props: { findings: FindingRow[] }): OrcaNode {
  const ids = read(selected)
  return (
    <Stack gap="xs">
      {props.findings.map((f) => (
        <Checkbox
          key={f.id}
          label={`${f.id} · ${f.severity}`}
          description={f.title}
          checked={ids.includes(f.id)}
          onChange={(checked) => update(selected, (list) => (checked ? [...list, f.id] : list.filter((id) => id !== f.id)))}
        />
      ))}
    </Stack>
  )
}

const versioned = (f: FindingRow) => ({ findingId: f.id, expectedVersion: f.version })

/** Runs one write per finding; reports how many succeeded and the first failure. */
async function each(rows: FindingRow[], verb: string, work: (f: FindingRow) => Promise<unknown>) {
  const failures: string[] = []
  await call(async () => {
    for (const f of rows) {
      try {
        await work(f)
      } catch (error) {
        failures.push(`${f.id}: ${message(error)}`)
      }
    }
  })
  set(notice, failures.length
    ? { tone: 'warning', text: `${rows.length - failures.length} of ${rows.length} ${verb}. ${failures[0]}` }
    : { tone: 'success', text: `${plural(rows.length, 'finding')} ${verb}` })
  set(selected, [])
  set(selecting, null)
  await refresh()
}

// ---- home ---------------------------------------------------------------------------------------

function Header(): OrcaNode {
  const s = read(state)
  const open = read(openFindings)
  const running = read(activeRequests).length + read(runningTasks).length
  const counts = countBySeverity(open)
  return (
    <Box padding="sm" radius="md" background="muted" gap="sm">
      <Row justify="between" align="center" gap="sm">
        <Row gap="sm" align="center">
          <Beaver />
          <Box minWidth={0} shrink>
            <Heading level={2}>Code Beaver</Heading>
            <Text size="xs" muted truncate>{s ? branchOf(s) : '…'}</Text>
          </Box>
        </Row>
        <Row gap="none" align="center">
          <IconButton icon="refresh" label="Refresh" variant="ghost" size="sm" onPress={() => void refresh()} disabled={read(busy)} />
          <IconButton icon="settings" label="Settings" variant="ghost" size="sm" onPress={() => void openSettings()} />
        </Row>
      </Row>
      <SeverityBar counts={counts} />
      <Row justify="between" align="center" gap="sm" wrap>
        <Row gap="xs" align="center" wrap>
          <SeverityBadges counts={counts} empty="✓ Dam holds" />
          {running > 0 ? (
            <Row gap="xs" align="center">
              <Spinner label={`${running} running`} labelHidden />
              <Text size="sm">{`${running} running`}</Text>
            </Row>
          ) : null}
        </Row>
        <Button variant="solid" icon="add" size="sm" onPress={openLaunch} disabled={!s}>
          Review
        </Button>
      </Row>
    </Box>
  )
}

/** Where a review request stands, in words (for host-run reviews: waiting, claimed, orphaned). */
function requestPhase(r: RequestRow, connections: readonly string[]): string {
  if (r.status === 'queued') return `Waiting for ${r.host ?? 'a reviewer'}`
  if (r.status === 'uncertain' && r.claimant && !connections.includes(r.claimant))
    return `${r.host ?? 'The host'} stopped before starting the reviewer`
  if (r.status === 'uncertain') return r.claimant ? `Starting in ${r.host ?? 'the host'}` : 'Launch uncertain'
  return [r.model, r.scope].filter(Boolean).join(' · ')
}

/** Reviewers and agents at work, each with Open or Focus (and Cancel for a reviewer). */
function Running(): OrcaNode {
  const s = read(state)
  const requests = read(activeRequests)
  const tasks = read(runningTasks)
  if (!s || (requests.length === 0 && tasks.length === 0)) return null
  const focusable = s.capabilities?.focus ?? false
  const focus = (terminalId: string) => void call(() => plugin.request('terminal.focus', { terminalId }))
  return (
    <Collapsible title={`Running · ${requests.length + tasks.length}`} defaultOpen>
      <Stack gap="xs">
        {requests.map((r) => (
          <Row key={r.id} gap="sm" align="center">
            <Spinner label="Reviewing" labelHidden />
            <Box grow shrink minWidth={0}>
              <Text size="sm" weight="medium" truncate>{`${r.name ?? 'Review'} · ${[r.host, r.agent].filter(Boolean).join(' · ') || 'reviewer'}`}</Text>
              <Text size="sm" muted>
                {`${requestPhase(r, s.connections ?? [])} · `}
                <RelativeTime at={r.createdAt} format="duration" />
              </Text>
            </Box>
            {s.capabilities?.resume && r.host === 'opencode' && r.hostSessionId ? (
              <IconButton icon="open-external" label="Open the reviewer's session" variant="ghost" size="sm" onPress={() => void call(() => plugin.request('session.open', { sessionId: r.hostSessionId! }))} />
            ) : null}
            {focusable && r.terminalId ? <IconButton icon="terminal" label="Focus the reviewer's terminal" variant="ghost" size="sm" onPress={() => focus(r.terminalId!)} /> : null}
            <ConfirmIcon
              id={`cancel:${r.id}`}
              icon="stop"
              label="Cancel this review"
              confirm="Cancel review"
              onConfirm={() => call(() => plugin.request('review.cancel', { requestId: r.id }), 'Review cancelled').then(refresh)}
            />
          </Row>
        ))}
        {tasks.map(([id, t]) => (
          <Row key={`${t.recordId}:${id}`} gap="sm" align="center">
            <Spinner label="Working" labelHidden />
            <Box grow shrink minWidth={0}>
              <Text size="sm" weight="medium" truncate>{`${t.mode === 'check' ? 'Check' : t.mode === 'plan' ? 'Plan' : 'Fix'} ${id} · ${t.agent ?? 'agent'}`}</Text>
              <Text size="sm" muted>
                {t.startedAt ? <RelativeTime at={t.startedAt} format="duration" /> : 'starting'}
              </Text>
            </Box>
            {focusable && t.terminalId ? <IconButton icon="terminal" label="Focus the agent's terminal" variant="ghost" size="sm" onPress={() => focus(t.terminalId!)} /> : null}
          </Row>
        ))}
      </Stack>
    </Collapsible>
  )
}

/** A review's actions as one row of icons; destructive ones confirm in place. */
function SectionMenu(props: { section: Section }): OrcaNode {
  const r = props.section.review!
  const revision = read(state)?.revision ?? 0
  const name = r.name ?? r.id
  return (
    <Row wrap gap="none" align="center">
      <IconButton icon="check" label={`Select findings of ${name}`} variant="ghost" size="sm" disabled={props.section.open.length === 0} onPress={() => {
        set(selecting, props.section.key)
        set(selected, [])
      }} />
      <IconButton icon="book" label={`Open review ${name}`} variant="ghost" size="sm" onPress={() => void openReview(r.id)} />
      <IconButton icon="edit" label={`Rename ${name}`} variant="ghost" size="sm" onPress={() => set(renaming, r.id)} />
      <IconButton icon="download" label={`Export the report of ${name}`} variant="ghost" size="sm" onPress={() => void call(() => plugin.request('review.export', { reviewId: r.id, language: read(exportLanguage) })).then((x) => x && set(notice, { tone: 'success', text: `Report exported to ${x.path}` }))} />
      {props.section.open.length ? (
        <ConfirmIcon
          id={`resolve:${r.id}`}
          icon="zap"
          label={`Resolve all of ${name} and dissolve it`}
          confirm={`Resolve ${props.section.open.length} & dissolve`}
          onConfirm={() => call(() => plugin.request('review.resolveAndDissolve', { reviewId: r.id }), 'Open findings resolved; review dissolved').then(refresh)}
        />
      ) : null}
      <ConfirmIcon
        id={`dissolve:${r.id}`}
        icon="delete"
        label={`Dissolve ${name} (its findings stay)`}
        confirm="Confirm dissolve"
        onConfirm={() => call(() => plugin.request('review.manage', { reviewId: r.id, expectedRevision: revision, dissolve: true }), 'Review dissolved; its findings stay').then(refresh)}
      />
    </Row>
  )
}

function BulkBar(props: { section: Section }): OrcaNode {
  const rows = props.section.open.filter((f) => read(selected).includes(f.id))
  const none = rows.length === 0 || read(busy)
  return (
    <Stack gap="xs">
      <Row wrap gap="xs">
        <Button size="xs" icon="check" disabled={none} onPress={() => void call(() => plugin.request('finding.resolve', { findings: rows.map(versioned) })).then(async (r) => {
          if (!r) return
          const failed = r.results.filter((x) => !x.resolved)
          set(notice, failed.length ? { tone: 'warning', text: `${r.results.length - failed.length} resolved; ${failed[0]!.findingId}: ${failed[0]!.error}` } : { tone: 'success', text: `${plural(rows.length, 'finding')} marked resolved` })
          set(selected, [])
          set(selecting, null)
          await refresh()
        })}>Mark resolved</Button>
        <Button size="xs" disabled={none} onPress={() => void each(rows, 'ignored', (f) => plugin.request('finding.disposition', { ...versioned(f), state: 'ignored' }))}>Ignore</Button>
        <Button size="xs" disabled={none} onPress={() => void each(rows, 'deferred to docs/issues', (f) => plugin.request('finding.defer', versioned(f)))}>Defer</Button>
      </Row>
    </Stack>
  )
}

/** Select mode's first line: All, None, the count and Done; the rows below become checkboxes. */
function SelectBar(props: { section: Section }): OrcaNode {
  const count = props.section.open.filter((f) => read(selected).includes(f.id)).length
  return (
    <Row wrap gap="xs" align="center">
      <Button size="xs" onPress={() => set(selected, props.section.open.map((f) => f.id))}>All</Button>
      <Button size="xs" onPress={() => set(selected, [])} disabled={count === 0}>None</Button>
      <Box grow shrink minWidth={0}>
        <Text size="sm" muted>{`${count} selected`}</Text>
      </Box>
      <Button size="xs" variant="ghost" onPress={() => {
        set(selecting, null)
        set(selected, [])
      }}>Done</Button>
    </Row>
  )
}

function SectionView(props: { section: Section }): OrcaNode {
  const { section } = props
  const r = section.review
  const closedShown = read(showClosed)[section.key] ?? false
  const nav = [...section.open, ...(closedShown ? section.closed : [])].map((f) => f.id)
  const selectingHere = read(selecting) === section.key
  const closedCount = r ? Math.max(0, section.total - section.open.length - countOpenElsewhere(section)) : section.closed.length
  const openGlyphs = glyphCounts(countBySeverity(section.open))
  const title = r
    ? `${r.name ?? r.id} · ${section.open.length ? `${section.open.length} open` : '✓ clear'}`
    : `Misc · ${section.open.length} open`
  const description = r
    ? [ago(r.createdAt), openGlyphs, plural(r.changedFiles, 'file')].filter(Boolean).join(' · ')
    : [openGlyphs, 'from dissolved or expired reviews'].filter(Boolean).join(' · ')
  return (
    <Collapsible
      key={section.key}
      title={title}
      description={description}
      open={read(expanded)[section.key] ?? section.open.length > 0}
      onChange={(isOpen) => update(expanded, (m) => ({ ...m, [section.key]: isOpen }))}
    >
      <Stack gap="sm">
        {r ? (
          <Stack gap="xs">
            <SeverityBar counts={countBySeverity(section.open)} />
            <Row gap="sm" align="center" justify="between" wrap>
              <Box grow shrink minWidth={0}>
                {section.total > 0 ? (
                  <Text size="xs" muted>{`${closedCount}/${section.total} closed`}</Text>
                ) : (
                  <Text size="xs" muted>No findings</Text>
                )}
              </Box>
              <SectionMenu section={section} />
            </Row>
          </Stack>
        ) : section.open.length ? (
          <Row justify="end">
            <Button size="xs" variant="ghost" onPress={() => {
              set(selecting, selectingHere ? null : section.key)
              set(selected, [])
            }}>{selectingHere ? 'Done' : 'Select'}</Button>
          </Row>
        ) : null}
        {r && read(renaming) === r.id ? (
          <Row gap="xs" align="end">
            <Box grow shrink minWidth={0}>
              <Input
                label="New name (Enter to save)"
                defaultValue={r.name ?? ''}
                maxLength={200}
                onSubmit={(value) => {
                  set(renaming, null)
                  if (value.trim() && value.trim() !== r.name)
                    void call(() => plugin.request('review.manage', { reviewId: r.id, expectedRevision: read(state)?.revision ?? 0, name: value.trim() }), 'Renamed').then(refresh)
                }}
              />
            </Box>
            <Button size="sm" variant="ghost" onPress={() => set(renaming, null)}>Cancel</Button>
          </Row>
        ) : null}
        {selectingHere ? <SelectBar section={section} /> : null}
        {selectingHere ? (
          <SelectRows findings={section.open} />
        ) : (
          <FindingRows findings={section.open} sectionKey={section.key} nav={nav} label={`Open findings of ${r?.name ?? 'Misc'}`} />
        )}
        {selectingHere ? <BulkBar section={section} /> : null}
        <SectionDock section={section} />
        {r && section.open.length === 0 && section.closed.length === 0 ? (
          <Text size="sm" muted>Its findings are listed under newer reviews.</Text>
        ) : null}
        {r && section.open.length === 0 ? (
          <Row wrap gap="xs" align="center">
            <Text size="sm" muted>Nothing open.</Text>
            <ConfirmButton
              id={`dissolve-empty:${r.id}`}
              size="xs"
              label="Dissolve"
              confirm="Confirm dissolve"
              onConfirm={() => call(() => plugin.request('review.manage', { reviewId: r.id, expectedRevision: read(state)?.revision ?? 0, dissolve: true }), 'Review dissolved').then(refresh)}
            />
          </Row>
        ) : null}
        {section.closed.length ? (
          closedShown ? (
            <Stack gap="xs">
              <FindingRows findings={section.closed} sectionKey={section.key} nav={nav} label={`Closed findings of ${r?.name ?? 'Misc'}`} />
              <Button size="xs" variant="ghost" onPress={() => update(showClosed, (m) => ({ ...m, [section.key]: false }))}>Hide closed</Button>
            </Stack>
          ) : (
            <Button size="xs" variant="ghost" onPress={() => update(showClosed, (m) => ({ ...m, [section.key]: true }))}>
              {`Show ${section.closed.length} closed`}
            </Button>
          )
        ) : null}
      </Stack>
    </Collapsible>
  )
}

/** A section's dispatch dock: its open findings, or the ticked ones in Select mode. */
function SectionDock(props: { section: Section }): OrcaNode {
  const { section } = props
  const key = `s:${section.key}`
  const picking = read(selecting) === section.key
  const findings = picking ? section.open.filter((f) => read(selected).includes(f.id)) : section.open
  if (section.open.length === 0 && !(read(dockSent)[key] ?? []).length) return null
  return <Dock id={key} findings={findings} level="review" target={`${findings.length} ${picking ? 'selected' : 'open'}`} />
}

/** Findings of this review shown open under a newer review: not closed, just elsewhere. */
function countOpenElsewhere(section: Section): number {
  const r = section.review
  if (!r) return 0
  const mine = new Set([...section.open, ...section.closed].map((f) => f.id))
  return (read(state)?.findings ?? []).filter((f) => r.findingIds.includes(f.id) && !mine.has(f.id) && f.state === 'open').length
}

function Problem(): OrcaNode {
  const error = read(loadError)
  if (!error) return null
  if (/not installed/i.test(error))
    return (
      <Callout tone="danger" title="Code Beaver daemon not found">
        <Stack gap="xs">
          <Text>Build it with scripts/build-orca.sh, or set its path under Daemon path in Orca's plugin settings.</Text>
          <Button size="sm" icon="refresh" onPress={() => void refresh()}>Retry</Button>
        </Stack>
      </Callout>
    )
  if (/no workspace is focused|no local path/i.test(error))
    return <EmptyState title="Open a workspace" description="Code Beaver follows the focused workspace: open one to see its reviews and findings." icon="folder" />
  return (
    <Callout tone="danger" title="Could not reach Code Beaver">
      <Stack gap="xs">
        <Text>{error}</Text>
        <Button size="sm" icon="refresh" onPress={() => void refresh()}>Retry</Button>
      </Stack>
    </Callout>
  )
}

function Home(): OrcaNode {
  const s = read(state)
  const list = read(sections)
  if (!s && read(loadError))
    return (
      <Stack gap="sm">
        <Heading level={2}>Code Beaver</Heading>
        <Problem />
      </Stack>
    )
  if (!s)
    return (
      <Stack gap="sm">
        <Row gap="sm" align="center">
          <Beaver />
          <Heading level={2}>Code Beaver</Heading>
        </Row>
        <Text size="sm" muted>Gnawing through your findings…</Text>
        <Skeleton lines={2} label="Loading reviews" />
        <Skeleton shape="block" label="Loading findings" />
      </Stack>
    )
  return (
    <Stack gap="sm">
      <Header />
      <Problem />
      <Notice />
      {s.maintenanceError ? <Callout tone="warning" title="Maintenance">{s.maintenanceError.message}</Callout> : null}
      <Running />
      {list.length === 0 ? (
        <Box padding="md" radius="md" border align="center" gap="sm">
          <Beaver size="sm" />
          <Heading level={3}>Nothing to gnaw on</Heading>
          <Text size="sm" muted>Review your changes: findings appear here, grouped under the review that found them.</Text>
          <Button variant="solid" icon="add" onPress={openLaunch}>New review</Button>
        </Box>
      ) : (
        list.map((section) => <SectionView key={section.key} section={section} />)
      )}
    </Stack>
  )
}

// ---- finding ------------------------------------------------------------------------------------

function FindingNav(): OrcaNode {
  const ids = read(navIds)
  const id = read(findingId)
  const index = id ? ids.indexOf(id) : -1
  if (ids.length < 2 || index < 0) return null
  const to = (i: number) => void openFinding(ids[(i + ids.length) % ids.length]!)
  return (
    <Row gap="xs" align="center">
      <Text size="sm" muted>{`${index + 1}/${ids.length}`}</Text>
      <IconButton size="xs" variant="ghost" icon="collapse" label="Previous finding" onPress={() => to(index - 1)} />
      <IconButton size="xs" variant="ghost" icon="expand" label="Next finding" onPress={() => to(index + 1)} />
    </Row>
  )
}

function Part(props: { title: string; children?: OrcaNode }): OrcaNode {
  return (
    <Stack gap="xs">
      <Text weight="semibold">{props.title}</Text>
      {props.children ?? null}
    </Stack>
  )
}

/** The first sentence of a Markdown text, plain: a finding's lead on its card. */
function leadOf(markdown: string): string {
  const plain = markdown.replace(/```[\s\S]*?```/g, ' ').replace(/[`*_>#[\]]/g, '').replace(/\s+/g, ' ').trim()
  const sentence = plain.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? plain
  return sentence.length > 160 ? `${sentence.slice(0, 157).trimEnd()}…` : sentence
}

/** What a card's foot says about a finding: its patch, steering, agent check and fix in progress. */
function cardStatus(f: FindingRow): string {
  const task = read(state)?.tasks[f.id]
  return [
    task && task.state !== 'cancelled' ? taskLabel(task) : '',
    f.hasPatch && f.state === 'open' ? '⚑ patch' : '',
    f.fixChoice === 'steering' ? '✎ steered' : '',
    f.assessment ? ASSESSED[f.assessment.outcome]?.text ?? '' : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

/**
 * One finding, whole: severity, type and ID; the title; its location (opens the file at the line);
 * a lead; then its status and the actions the caller gives. Any view that shows a finding by
 * itself uses it.
 */
function FindingCard(props: { f: FindingRow; lead?: string; actions?: OrcaNode }): OrcaNode {
  const { f } = props
  const status = cardStatus(f)
  return (
    // Three bands split by hairlines: overline, title and location · the lead as body text · the foot.
    <Box border={sevTone(f.severity)} radius="md" padding="md" gap="sm" background="card">
      <Stack gap="xs">
        <Row gap="xs" align="center" wrap>
          <Badge tone={sevTone(f.severity)}>{`${SEV_GLYPH[f.severity] ?? ''} ${f.severity}`}</Badge>
          <Badge>{f.type}</Badge>
          {f.state !== 'open' ? <Badge tone={stateTone(f.state)}>{f.state}</Badge> : null}
          <Box grow />
          <Text size="xs" muted>{f.id}</Text>
        </Row>
        <Title text={f.title} level={2} />
        <Row justify="start">
          <Link onPress={() => void call(() => plugin.request('finding.open', { findingId: f.id }))}>{`${f.file}:${f.line}`}</Link>
        </Row>
      </Stack>
      {props.lead ? <Separator /> : null}
      {props.lead ? <Text size="md">{props.lead}</Text> : null}
      <Separator />
      <Text size="xs" muted truncate>{status}</Text>
      {props.actions ?? null}
    </Box>
  )
}

function ProblemTab(props: { f: FindingDetail }): OrcaNode {
  const { f } = props
  return (
    <Stack gap="sm">
      {f.assessment ? (
        <Callout tone={ASSESSED[f.assessment.outcome]?.tone ?? 'neutral'} title={`Agent check: ${ASSESSED[f.assessment.outcome]?.text ?? f.assessment.outcome}`}>
          <Stack gap="xs">
            {f.assessment.explanation ? <Text size="sm">{f.assessment.explanation}</Text> : null}
            <Text size="sm" muted>
              {`${f.assessment.actor} · `}
              <RelativeTime at={f.assessment.at} />
            </Text>
          </Stack>
        </Callout>
      ) : null}
      {f.deferred ? <Callout tone="accent" title="Deferred to an issue">{f.deferred.path}</Callout> : null}
      <Markdown content={f.problem} />
      {f.violation ? (
        <Callout tone="neutral" title="Rule" icon="book">
          <Markdown content={f.violation} />
        </Callout>
      ) : null}
      {f.risks?.length ? (
        <Callout tone="danger" title="If left" icon="warning">
          <Markdown content={f.risks.map((risk) => `- ${risk}`).join('\n')} />
        </Callout>
      ) : null}
    </Stack>
  )
}

function CodeTab(props: { f: FindingDetail }): OrcaNode {
  const { f } = props
  const h = read(lineHistory)
  const reviews = owners(f, read(liveReviews))
  return (
    <Stack gap="sm">
      <CodeView code={f.context} language={languageOf(f.file)} label={`Evidence at ${f.file}:${f.line}`} wrap maxHeight="md" />
      <Box border radius="md" padding="sm" background="card">
        <Collapsible title="Explanation" open={read(explanationOpen)} onChange={(open) => set(explanationOpen, open)}>
          <ExplainSection f={f} />
        </Collapsible>
      </Box>
      <KeyValue
        items={[
          { label: 'Reported', value: reviews.length ? reviews.map((r) => r.name ?? r.id).join(', ') : 'dissolved reviews' },
          { label: 'Seen', value: plural(f.occurrences, 'review') },
        ]}
      />
      {h ? (
        <Stack gap="xs">
          <Text size="sm" muted>{h.note}</Text>
          {h.commits.length === 0 ? (
            <Text size="sm" muted>No commits touch these lines.</Text>
          ) : (
            <List label="Commits touching these lines">
              {h.commits.map((c) => (
                <ListItem key={c.hash} icon="branch" title={c.message} description={`${c.hash.slice(0, 8)} · ${c.author} · ${c.date.slice(0, 10)}`} />
              ))}
            </List>
          )}
        </Stack>
      ) : (
        <Row>
          <Button size="sm" icon="branch" disabled={read(busy)} onPress={() => void call(() => plugin.request('finding.history', { findingId: f.id })).then((r) => set(lineHistory, r ?? null))}>
            Line history
          </Button>
        </Row>
      )}
    </Stack>
  )
}

function FixTab(props: { f: FindingDetail }): OrcaNode {
  const { f } = props
  const p = read(patchPreview)
  return (
    <Stack gap="sm">
      <Callout tone="success" title="Recommended" icon="check">
        <Markdown content={f.proposedFix} />
      </Callout>
      <SteeringSection f={f} />
      {f.patch && f.state === 'open' ? (
        <Stack gap="xs">
          <Row gap="xs" align="center">
            <Box grow shrink minWidth={0}>
              <Text size="sm" weight="semibold">Patch</Text>
            </Box>
            {p ? <Badge tone="success">applies</Badge> : null}
          </Row>
          <CodeView code={f.patch.diff} language="diff" label={`Patch for ${f.id}`} wrap maxHeight="md" />
          {p ? (
            <Row wrap gap="xs">
              <ConfirmButton
                id={`apply:${f.id}`}
                primary
                size="sm"
                icon="check"
                label={`Apply to ${plural(p.files.length, 'file')}`}
                confirm="Confirm apply"
                onConfirm={() =>
                  call(() => plugin.request('finding.patchApply', { findingId: f.id, expectedVersion: p.findingVersion, diffHash: p.diffHash, files: p.files })).then(async (r) => {
                    set(patchPreview, null)
                    if (r) set(notice, r.status === 'applied' ? { tone: 'success', text: `Patch applied; ${f.id} marked fixed (no tests run).` } : { tone: 'warning', text: `Patch outcome ${r.status}: inspect the files.` })
                    await refresh()
                  })
                }
              />
            </Row>
          ) : (
            <Row>
              <Button size="sm" icon="check" disabled={read(busy)} onPress={() => void call(() => plugin.request('finding.patchPreview', { findingId: f.id })).then((r) => set(patchPreview, r ?? null))}>
                Check it applies
              </Button>
            </Row>
          )}
        </Stack>
      ) : null}
    </Stack>
  )
}

function SteeringSection(props: { f: FindingDetail }): OrcaNode {
  const { f } = props
  const open = f.state === 'open'
  const v = versioned(f)
  const text = read(steering)
  const saved = f.directive?.text ?? ''
  return (
    <Stack gap="sm">
      <Row gap="xs" align="center">
        <Box grow shrink minWidth={0}>
          <Text size="sm" weight="semibold">Steering</Text>
        </Box>
        {open ? <Button size="xs" variant="ghost" icon="download" onPress={() => set(steering, f.proposedFix)}>Start from this</Button> : null}
      </Row>
      <Textarea label="Your steering" rows={5} value={text} disabled={!open} placeholder="Return a typed error instead of panicking; keep the public API." onChange={(value) => set(steering, value)} />
      {open ? (
        <Row wrap gap="xs">
          <Button size="sm" variant="solid" disabled={read(busy) || text === saved} onPress={() => void call(() => plugin.request('finding.directive', { ...v, text }), text.trim() ? 'Steering saved and selected' : 'Steering cleared').then(refresh)}>
            Save
          </Button>
          {saved || text ? (
            <Button size="sm" variant="ghost" disabled={read(busy)} onPress={() => {
              set(steering, '')
              if (saved) void call(() => plugin.request('finding.directive', { ...v, text: '' }), 'Steering cleared').then(refresh)
            }}>Clear</Button>
          ) : null}
        </Row>
      ) : null}
    </Stack>
  )
}

function FindingLog(props: { f: FindingDetail }): OrcaNode {
  return (
    <Stack gap="xs">
      {props.f.history.slice().reverse().map((entry, i) => (
        <Stack key={String(i)} gap="none">
          <Row gap="xs" align="center" wrap>
            <Badge tone={stateTone(entry.state)}>{entry.state}</Badge>
            <Text size="sm">{entry.actor}</Text>
            <Text size="sm" muted>
              <RelativeTime at={entry.at} />
            </Text>
          </Row>
          {entry.reason ? <Text size="sm" muted>{entry.reason}</Text> : null}
        </Stack>
      ))}
    </Stack>
  )
}

// ---- explain ------------------------------------------------------------------------------------

async function startExplainer(findingId: string) {
  await call(() => plugin.request('finding.explain', { findingId }), 'Explainer started: an agent investigates and publishes it here.')
}

const ROLE_TONE: Record<string, Tone> = { entry: 'accent', call: 'neutral', data: 'neutral', check: 'warning', failure: 'danger', fix: 'success', test: 'accent' }
const KIND_ICON: Record<string, 'play' | 'next' | 'filter' | 'error' | 'check' | 'link'> = {
  start: 'play', step: 'next', decision: 'filter', failure: 'error', fix: 'check', external: 'link',
}

/** A frame's real code with its line numbers; the cited lines carry ▶. */
function frameCode(frame: ExplainerFrame): string {
  const width = String(frame.start + frame.code.length).length
  const last = frame.endLine ?? frame.line
  return frame.code
    .map((line, i) => {
      const n = frame.start + i
      return `${n >= frame.line && n <= last ? '▶' : ' '}${String(n).padStart(width)} │ ${line}`
    })
    .join('\n')
}

/** The flowchart as a tree that follows the arrows from the start (a repeated step shows ↺). */
function flowTree(flow: NonNullable<ExplainerSpec['flow']>) {
  const targets = new Set(flow.edges.map((e) => e.to))
  const roots = flow.nodes.filter((n) => !targets.has(n.id))
  const byId = new Map(flow.nodes.map((n) => [n.id, n]))
  const seen = new Set<string>()
  let counter = 0
  type FlowItem = { key: string; label: string; description?: string; icon: (typeof KIND_ICON)[string]; children?: FlowItem[] }
  const item = (id: string, via?: string): FlowItem => {
    const node = byId.get(id)!
    const key = `${id}-${counter++}`
    const label = `${via ? `[${via}] ` : ''}${node.label}`
    if (seen.has(id)) return { key, label: `↺ ${label}`, icon: KIND_ICON[node.kind ?? 'step'] ?? 'next' }
    seen.add(id)
    const children = flow.edges.filter((e) => e.from === id).map((e) => item(e.to, e.label))
    return { key, label, icon: KIND_ICON[node.kind ?? 'step'] ?? 'next', ...(node.kind && node.kind !== 'step' ? { description: node.kind } : {}), ...(children.length ? { children } : {}) }
  }
  const items = (roots.length ? roots : flow.nodes.slice(0, 1)).map((n) => item(n.id))
  const keys: string[] = []
  const walk = (list: FlowItem[]): void => list.forEach((i) => {
    keys.push(i.key)
    if (i.children) walk(i.children)
  })
  walk(items)
  return { items, keys }
}

function ExplainSection(props: { f: FindingDetail }): OrcaNode {
  const { f } = props
  const e = f.explainer
  const s = read(state)
  const running = s?.tasks[f.id]
  if (!e)
    return (
      <Box padding="md" radius="md" border align="center" gap="sm">
        <Beaver size="sm" />
        <Heading level={3}>Let the beaver draw it</Heading>
        <Text size="sm" muted>
          An agent follows the code to this line and publishes a visual explainer: the call path with the real code at every step, a flowchart, who talks to whom, the fix and how to reproduce it. It shows here, as an editable Excalidraw board and as a page.
        </Text>
        <Button variant="solid" icon="lightbulb" disabled={read(busy) || running?.state === 'running'} onPress={() => void startExplainer(f.id)}>
          Explain visually
        </Button>
      </Box>
    )
  const { spec, frames, outputs } = e
  const open = (path: string) => void call(() => plugin.request('workspace.openFile', { path }))
  const tree = spec.flow ? flowTree(spec.flow) : null
  return (
    <Stack gap="sm">
      <Row wrap gap="xs" align="center" justify="between">
        <Text size="xs" muted>
          {`By ${e.actor} · `}
          <RelativeTime at={e.createdAt} />
        </Text>
        <Row gap="none">
          {outputs.excalidraw ? <IconButton icon="layers" label="Open the diagram board (Excalidraw)" variant="ghost" size="sm" onPress={() => open(outputs.excalidraw!)} /> : null}
          {outputs.html ? <IconButton icon="globe" label={`Open the page (${outputs.html})`} variant="ghost" size="sm" onPress={() => open(outputs.html!)} /> : null}
          {outputs.markdown ? <IconButton icon="file-text" label="Open the Markdown (Mermaid)" variant="ghost" size="sm" onPress={() => open(outputs.markdown!)} /> : null}
          <IconButton icon="refresh" label="Explain again" variant="ghost" size="sm" disabled={read(busy)} onPress={() => void startExplainer(f.id)} />
        </Row>
      </Row>
      <Markdown content={spec.summary} />
      <Part title={`Where it happens · ${frames.length} step${frames.length === 1 ? '' : 's'}`}>
        <Stack gap="sm">
          {frames.map((frame, i) => (
            <Stack key={`${frame.file}:${frame.line}:${i}`} gap="xs">
              <Row gap="xs" wrap align="center">
                <Badge tone={ROLE_TONE[frame.role] ?? 'neutral'}>{`${i + 1} · ${frame.role}`}</Badge>
                <Text size="sm" weight="semibold">{frame.title}</Text>
              </Row>
              <Text size="xs" muted>{`${frame.file}:${frame.line}${frame.endLine && frame.endLine !== frame.line ? `–${frame.endLine}` : ''}`}</Text>
              <CodeView code={frameCode(frame)} language={frame.language} label={`${frame.file} around line ${frame.line}`} maxHeight="md" />
              {frame.note ? <Text size="sm">{frame.note}</Text> : null}
            </Stack>
          ))}
        </Stack>
      </Part>
      {tree ? (
        <Part title="How it flows">
          <Tree label="Flowchart" items={tree.items} defaultExpanded={tree.keys} />
        </Part>
      ) : null}
      {spec.sequence?.length ? (
        <Part title="Who talks to whom">
          <List label="Messages">
            {spec.sequence.map((m, i) => <ListItem key={String(i)} icon="next" title={m.message} description={`${m.from} → ${m.to}`} />)}
          </List>
        </Part>
      ) : null}
      {spec.fix ? (
        <Part title="The fix">
          <Markdown content={spec.fix.summary} />
          {spec.fix.code ? <CodeView code={spec.fix.code} language={spec.fix.language ?? 'plaintext'} label="Fix sketch" wrap maxHeight="md" /> : null}
        </Part>
      ) : null}
      {spec.reproduce?.length ? (
        <Part title="Reproduce it">
          <Markdown content={spec.reproduce.map((step, i) => `${i + 1}. ${step}`).join('\n')} />
        </Part>
      ) : null}
    </Stack>
  )
}

/** Triage on the left; secondary actions in a native dropdown on the right. */
function FindingActions(props: { f: FindingDetail }): OrcaNode {
  const { f } = props
  const open = f.state === 'open'
  return (
    <Row gap="none" align="center" wrap>
      {open ? (
        <IconButton icon="check" label="Mark resolved" variant="ghost" size="sm" disabled={read(busy)} onPress={() => void call(() => plugin.request('finding.resolve', { findings: [versioned(f)] })).then(async (r) => {
          const result = r?.results[0]
          if (result) set(notice, result.resolved ? { tone: 'success', text: `${f.id} marked resolved` } : { tone: 'warning', text: result.error ?? 'Not resolved' })
          await refresh()
        })} />
      ) : null}
      {open ? <IconButton icon="close" label="Ignore" variant="ghost" size="sm" disabled={read(busy)} onPress={() => void call(() => plugin.request('finding.disposition', { ...versioned(f), state: 'ignored' }), 'Ignored').then(refresh)} /> : null}
      {f.state === 'ignored' ? <IconButton icon="refresh" label="Restore" variant="ghost" size="sm" disabled={read(busy)} onPress={() => void call(() => plugin.request('finding.disposition', { ...versioned(f), state: 'open' }), 'Restored').then(refresh)} /> : null}
      {open ? <IconButton icon="file-text" label="Defer to issue" variant="ghost" size="sm" disabled={read(busy)} onPress={() => void call(() => plugin.request('finding.defer', versioned(f))).then(async (r) => {
        if (r) set(notice, { tone: 'success', text: `Deferred to ${r.path}` })
        await refresh()
      })} /> : null}
      <Box grow />
      <Select label="More actions" labelHidden placeholder="⋯" value="" options={[
        ...(open ? [{ value: 'check', label: 'Check if still present' }] : []),
        { value: 'logs', label: read(logsOpen) ? 'Hide logs' : 'Show logs' },
        { value: 'copy', label: 'Copy' },
        { value: 'explain', label: 'Explain' },
      ]} onChange={(action) => {
        if (action === 'check' && open) {
          editDock(`f:${f.id}`, { open: true, mode: 'check' })
          void loadDockPrompt(`f:${f.id}`, [f.id])
        }
        if (action === 'logs') set(logsOpen, !read(logsOpen))
        if (action === 'copy') set(copyOpen, !read(copyOpen))
        if (action === 'explain') {
          set(findingTab, 'code')
          set(explanationOpen, true)
          if (!f.explainer) void startExplainer(f.id)
        }
      }} />
    </Row>
  )
}

function FindingView(): OrcaNode {
  const f = read(finding)
  const tab = read(findingTab)
  const error = read(findingError)
  if (!f)
    return (
      <Stack gap="sm">
        <TopBar />
        {error ? (
          <EmptyState title="Finding unavailable" description={error} icon="file" />
        ) : (
          <Stack gap="sm">
            <Skeleton lines={2} label="Loading finding" />
            <Skeleton shape="block" label="Loading evidence" />
          </Stack>
        )}
      </Stack>
    )
  // The dock reads the live row (fix choice, version) so a change made elsewhere shows at once.
  const row = read(state)?.findings.find((x) => x.id === f.id) ?? f
  return (
    <Stack gap="sm">
      <TopBar>
        <FindingNav />
      </TopBar>
      <FindingCard f={f} lead={leadOf(f.problem)} actions={<FindingActions f={f} />} />
      <Collapsible title="Logs" open={read(logsOpen)} onChange={(open) => set(logsOpen, open)}>
        <FindingLog f={f} />
      </Collapsible>
      {read(copyOpen) ? <Textarea label="Select and copy" rows={10} value={f.excerpt} /> : null}
      <Notice />
      <FindingTabs />
      {tab === 'problem' ? <ProblemTab f={f} /> : null}
      {tab === 'code' ? <CodeTab f={f} /> : null}
      {tab === 'fix' ? <FixTab f={f} /> : null}
      <Dock id={`f:${f.id}`} findings={row.state === 'open' ? [row] : []} tracked={[f.id]} level="finding" />
    </Stack>
  )
}

// ---- review -------------------------------------------------------------------------------------

const STEERING_TONE: Record<string, Tone> = { Pass: 'success', Warn: 'warning', Fail: 'danger' }

function ReviewView(): OrcaNode {
  const id = read(reviewId)
  const s = read(state)
  const detail = read(review)
  const error = read(reviewError)
  if (!detail || detail.id !== id)
    return (
      <Stack gap="sm">
        <TopBar />
        {error ? <EmptyState title="Review unavailable" description={error} icon="book" /> : <Skeleton lines={3} label="Loading review" />}
      </Stack>
    )
  const row = (s?.reviews ?? []).find((r) => r.id === id)
  const members = detail.summary.findingIds
    .map((fid) => s?.findings.find((f) => f.id === fid))
    .filter((f): f is FindingRow => f !== undefined)
  const open = members.filter((f) => f.state === 'open').sort(byPriority)
  const closed = members.filter((f) => f.state !== 'open').sort(byPriority)
  const nav = [...open, ...closed].map((f) => f.id)
  const live = row?.available ?? false
  const revision = s?.revision ?? 0
  const name = detail.name ?? detail.id
  return (
    <Stack gap="sm">
      <TopBar />
      <Box padding="sm" radius="md" background="muted" gap="xs">
        <Title text={name} />
        <SeverityBar counts={detail.summary.counts} />
        <Row wrap gap="xs">
          <SeverityBadges counts={detail.summary.counts} empty="✓ No findings" />
          <Badge>{plural(detail.changedFiles.length, 'file')}</Badge>
          {detail.steering ? <Badge tone={STEERING_TONE[detail.steering.status] ?? 'neutral'}>{`Steering ${detail.steering.status}`}</Badge> : null}
          {!live ? <Badge tone="neutral">dissolved</Badge> : null}
        </Row>
      </Box>
      <KeyValue
        items={[
          { label: 'Reviewed', value: new Date(detail.createdAt).toLocaleString() },
          { label: 'Scope', value: detail.scope.mode === 'snapshot' ? 'the code as it is (no diff)' : detail.scope.mode },
          ...(detail.baseRef ? [{ label: 'Base', value: detail.baseRef, code: true }] : []),
          ...(detail.headRef ? [{ label: 'Head', value: detail.headRef.slice(0, 10), code: true }] : []),
        ]}
      />
      {detail.focus ? <Callout tone="neutral" title="Focus">{detail.focus}</Callout> : null}
      {detail.summary.statement ? <Markdown content={detail.summary.statement} /> : null}
      {detail.steering?.note ? <Callout tone={STEERING_TONE[detail.steering.status] ?? 'neutral'} title="Steering compliance">{detail.steering.note}</Callout> : null}
      <Notice />
      {live ? (
        <Row wrap gap="xs">
          <ConfirmButton
            id={`resolve:${detail.id}`}
            primary
            icon="check"
            disabled={open.length === 0}
            label="Resolve all & dissolve"
            confirm={`Resolve ${open.length} & dissolve`}
            onConfirm={() => call(() => plugin.request('review.resolveAndDissolve', { reviewId: detail.id }), 'Open findings resolved; review dissolved').then(async () => {
              await refresh()
              go('home')
            })}
          />
          <ConfirmButton
            id={`dissolve:${detail.id}`}
            label="Dissolve"
            confirm="Confirm dissolve"
            onConfirm={() => call(() => plugin.request('review.manage', { reviewId: detail.id, expectedRevision: revision, dissolve: true }), 'Review dissolved; its findings stay').then(async () => {
              await refresh()
              go('home')
            })}
          />
        </Row>
      ) : null}
      <Text weight="semibold">{`Findings · ${open.length} open`}</Text>
      {members.length === 0 ? <Text size="sm" muted>No findings: the reviewer found nothing to report.</Text> : null}
      <FindingRows findings={open} sectionKey={detail.id} nav={nav} label="Open findings" />
      {live && open.length ? <Dock id={`s:${detail.id}`} findings={open} level="review" target={`${open.length} open`} /> : null}
      {closed.length ? (
        <Collapsible title={`Closed · ${closed.length}`}>
          <FindingRows findings={closed} sectionKey={detail.id} nav={nav} label="Closed findings" />
        </Collapsible>
      ) : null}
      {detail.changes?.length ? (
        <Collapsible title={`Changes · ${detail.changes.length}`}>
          <List label="Changes">
            {detail.changes.map((c) => <ListItem key={c.file} icon="file" title={c.file} description={c.purpose} />)}
          </List>
        </Collapsible>
      ) : null}
      {detail.testingAdvice?.length ? <TestingAdviceSection reviewId={detail.id} advice={detail.testingAdvice} /> : null}
      {detail.fullReport ? (
        <Collapsible title="Full report">
          <Markdown content={detail.fullReport} />
        </Collapsible>
      ) : null}
      <Separator />
      <Stack gap="xs">
        <Row gap="xs" align="end" wrap>
          <Box grow shrink minWidth={0}>
            <Select
              label="Report language"
              value={read(exportLanguage)}
              options={[{ value: 'en', label: 'English' }, { value: 'fr', label: 'Français' }]}
              onChange={(v) => set(exportLanguage, v as ExportLanguage)}
            />
          </Box>
          <Button icon="download" disabled={read(busy)} onPress={() => void call(() => plugin.request('review.export', { reviewId: detail.id, language: read(exportLanguage) })).then((x) => x && set(notice, { tone: 'success', text: `Report exported to ${x.path}` }))}>
            Export report
          </Button>
        </Row>
        <Text size="sm" muted>Writes Markdown under docs/reports/ in this checkout; never overwrites.</Text>
      </Stack>
      {live ? (
        <Input
          label="Rename (Enter to save)"
          defaultValue={detail.name ?? ''}
          maxLength={200}
          onSubmit={(value) => {
            if (!value.trim() || value.trim() === detail.name) return
            void call(() => plugin.request('review.manage', { reviewId: detail.id, expectedRevision: revision, name: value.trim() }), 'Renamed').then(refresh)
          }}
        />
      ) : null}
    </Stack>
  )
}

/** Issue #11: advice with a command runs in a terminal; advice with a prompt goes to an agent,
 *  one at a time or all at once. Plain advice stays text. */
function TestingAdviceSection(props: { reviewId: string; advice: readonly TestingAdvice[] }): OrcaNode {
  const items = props.advice.map((a, index) => ({ index, ...(typeof a === 'string' ? { label: a } : a) }))
  const actionable = items.filter((i) => i.command || i.prompt)
  const run = (index: number) => void call(() => plugin.request('advice.run', { reviewId: props.reviewId, index }), 'Running in a new terminal')
  const dispatch = (indexes?: number[]) =>
    void call(() => plugin.request('advice.dispatch', { reviewId: props.reviewId, ...(indexes ? { indexes } : {}) })).then((r) => {
      if (r) set(notice, { tone: 'success', text: `${plural(r.count, 'check')} sent to an agent` })
    })
  return (
    <Collapsible title={`Testing advice · ${items.length}`} description={actionable.length ? `${actionable.length} runnable` : undefined} defaultOpen={actionable.length > 0}>
      <Stack gap="sm">
        {actionable.length > 1 ? (
          <Row justify="end">
            <Button size="xs" icon="agent" disabled={read(busy)} onPress={() => dispatch()}>
              {`Dispatch all ${actionable.length}`}
            </Button>
          </Row>
        ) : null}
        {items.map((item) => (
          <Stack key={String(item.index)} gap="xs">
            <Row gap="xs" align="start">
              <Box grow shrink minWidth={0}>
                <Text size="sm">{`${item.command || item.prompt ? '▸' : '•'} ${item.label}`}</Text>
              </Box>
              {item.command ? <IconButton icon="play" label={`Run: ${item.command}`} variant="ghost" size="sm" disabled={read(busy)} onPress={() => run(item.index)} /> : null}
              {item.command || item.prompt ? (
                <IconButton icon="agent" label="Send this check to an agent" variant="ghost" size="sm" disabled={read(busy)} onPress={() => dispatch([item.index])} />
              ) : null}
            </Row>
            {item.command ? <CodeView code={item.command} language="shell" label={`Command for: ${item.label}`} wrap /> : null}
            {item.prompt ? <Text size="xs" muted>{item.prompt}</Text> : null}
          </Stack>
        ))}
      </Stack>
    </Collapsible>
  )
}

// ---- new review ---------------------------------------------------------------------------------

const SCOPES: { value: Scope; label: string }[] = [
  { value: 'all-vs-base', label: 'All changes vs base' },
  { value: 'uncommitted', label: 'Uncommitted changes' },
  { value: 'committed-vs-base', label: 'Commits vs base' },
  { value: 'range', label: 'A commit or range' },
  { value: 'snapshot', label: 'The code as it is (no diff)' },
]
/** Select options cannot be empty strings: this stands for "no override". */
const DEFAULT_BASE = '(default)'
const vsBase = (scope: Scope) => scope === 'all-vs-base' || scope === 'committed-vs-base'

function captureInput(form: LaunchForm, selection: readonly string[] | null) {
  return {
    scope: form.scope,
    ...(vsBase(form.scope) && form.base ? { base: form.base } : {}),
    ...(form.scope === 'range' && form.range.trim() ? { range: form.range.trim() } : {}),
    ...(selection ? { paths: [...selection] } : {}),
  }
}
const captureKey = (form: LaunchForm, selection: readonly string[] | null) => JSON.stringify(captureInput(form, selection))

let previewTimer: ReturnType<typeof setTimeout> | undefined
/** Debounced: re-captures what the review would see after the person stops typing. */
function schedulePreview(delay = 350) {
  clearTimeout(previewTimer)
  previewTimer = setTimeout(() => void runPreview(), delay)
}

async function runPreview() {
  const form = read(launch)
  const selection = read(paths)
  if (form.scope === 'range' && !form.range.trim()) {
    set(preview, null)
    set(previewError, null)
    return
  }
  const key = captureKey(form, selection)
  set(previewing, true)
  try {
    // The listing always shows every file; the fingerprint is the exact selection's.
    const full = await plugin.request('review.preview', captureInput(form, null))
    if (captureKey(read(launch), null) !== captureKey(form, null)) return // changed meanwhile
    set(preview, full)
    set(previewError, null)
    const chosen = selection ? await plugin.request('review.preview', captureInput(form, selection)) : full
    if (captureKey(read(launch), read(paths)) === key) set(fingerprint, { key, value: chosen.sourceFingerprint })
  } catch (error) {
    set(preview, null)
    set(fingerprint, null)
    set(previewError, message(error))
  } finally {
    set(previewing, false)
  }
}

const NEW_SESSION = '(new session)'

/** Reviewer choices offered by the companions serving this checkout, bundled reviewer first. */
function reviewerOptions(s: WorkspaceState | null): { value: string; label: string; host: string; agent: string }[] {
  return (s?.companions ?? []).flatMap((c) =>
    [...c.agents]
      .sort((a, b) => Number(b === 'Sherlock') - Number(a === 'Sherlock'))
      .map((agent) => ({ value: `${c.host}:${agent}`, label: `${c.host} · ${agent}`, host: c.host, agent })),
  )
}

/** Step 3 of New review: who reviews, with which model, in which session. */
function WhoFields(props: { form: LaunchForm; edit: (patch: Partial<LaunchForm>) => void }): OrcaNode {
  const s = read(state)
  const companions = s?.companions ?? []
  if (companions.length === 0)
    return (
      <Callout tone="warning" title="No reviewer available">
        Reviews run in opencode with the Code Beaver plugin. Open this workspace in opencode (with the plugin installed), then come back: it appears here on its own.
      </Callout>
    )
  const options = reviewerOptions(s)
  const chosen = options.find((o) => o.value === props.form.reviewer) ?? options[0]
  const companion = companions.find((c) => c.host === chosen?.host) ?? companions[0]!
  const sessions = companion.sessions ?? []
  return (
    <Stack gap="sm">
      <Select label="Reviewer" value={chosen?.value ?? ''} options={options.map(({ value, label }) => ({ value, label }))} onChange={(v) => props.edit({ reviewer: v, into: '' })} />
      {companion.models.length ? (
        <Select
          label="Model"
          value={props.form.model || DEFAULT_BASE}
          options={[{ value: DEFAULT_BASE, label: "Agent's default" }, ...companion.models.map((m) => ({ value: m, label: m }))]}
          onChange={(v) => props.edit({ model: v === DEFAULT_BASE ? '' : v })}
        />
      ) : (
        <Input label="Model (optional)" placeholder="provider/model — the agent's default otherwise" value={props.form.model} onChange={(v) => props.edit({ model: v })} />
      )}
      <Select
        label="Run in"
        value={props.form.into || NEW_SESSION}
        options={[
          { value: NEW_SESSION, label: 'A new session' },
          ...sessions.map((x) => ({ value: x.id, label: `${x.title ?? x.id}${x.agent ? ` · ${x.agent}` : ''}${x.busy ? ' (busy)' : ''}`, disabled: !!x.busy })),
        ]}
        onChange={(v) => props.edit({ into: v === NEW_SESSION ? '' : v })}
      />
    </Stack>
  )
}

function Launcher(): OrcaNode {
  const form = read(launch)
  const s = read(state)
  const agents = s?.agents ?? []
  const p = read(preview)
  const selection = read(paths)
  const refList = read(refs) ?? []
  const fp = read(fingerprint)
  const key = captureKey(form, selection)
  const ready = fp?.key === key
  const chosen = selection ? selection.length : p?.files.length ?? 0
  const edit = (patch: Partial<LaunchForm>) => {
    update(launch, (f) => ({ ...f, ...patch }))
    if ('scope' in patch || 'base' in patch || 'range' in patch) {
      set(paths, null)
      set(fingerprint, null)
      schedulePreview()
    }
  }
  const toggle = (file: string, on: boolean) => {
    const all = p?.files.map((x) => x.path) ?? []
    const current = selection ?? all
    const next = on ? all.filter((x) => current.includes(x) || x === file) : current.filter((x) => x !== file)
    set(paths, next.length === all.length ? null : next)
    set(fingerprint, null)
    schedulePreview(150)
  }
  const settingsBase = String(s?.settings.base ?? '')
  const baseOptions = [
    { value: DEFAULT_BASE, label: settingsBase ? `Checkout setting (${settingsBase})` : 'Remote default' },
    ...refList.filter((r) => r.kind !== 'tag').map((r) => ({ value: r.name, label: r.default ? `${r.name} (default)` : r.name })),
  ]
  const noDiff = form.scope === 'snapshot'
  const reviewer = reviewerOptions(s).find((o) => o.value === form.reviewer) ?? reviewerOptions(s)[0]
  const canStart = !!reviewer && !read(busy) && !read(previewing) && (noDiff || (p !== null && chosen > 0)) && (form.scope !== 'range' || form.range.trim() !== '')
  return (
    <Stack gap="sm">
      <TopBar />
      <Title text="New review" />
      <Text weight="semibold">1 · What</Text>
      <Select label="What to review" value={form.scope} options={SCOPES} onChange={(v) => edit({ scope: v as Scope })} />
      {vsBase(form.scope) ? <Select label="Base" value={form.base || DEFAULT_BASE} options={baseOptions} onChange={(v) => edit({ base: v === DEFAULT_BASE ? '' : v })} /> : null}
      {form.scope === 'range' ? <Input label="Commit or range" placeholder="main..HEAD or a commit" value={form.range} onChange={(v) => edit({ range: v })} /> : null}
      <Text weight="semibold">2 · Preview</Text>
      {read(previewing) && !p ? <Skeleton lines={3} label="Capturing the changes" /> : null}
      {read(previewError) ? <Callout tone="warning" title="Nothing captured">{read(previewError)}</Callout> : null}
      {p && noDiff ? <Text size="sm" muted>No diff: the reviewer reads the code as it is and chooses the files the focus needs.</Text> : null}
      {p && !noDiff ? (
        p.files.length === 0 ? (
          <Text size="sm" muted>No changes in this scope.</Text>
        ) : (
          <Stack gap="xs">
            <Text size="sm" muted>{`${chosen} of ${plural(p.files.length, 'file')}${p.baseRef ? ` vs ${p.baseRef}` : ''} · untick to narrow`}</Text>
            <Box maxHeight={320} scroll="y">
              <Stack gap="xs">
                {p.files.map((file) => (
                  <Checkbox
                    key={file.path}
                    label={file.path}
                    description={`+${file.added} −${file.removed}`}
                    checked={!selection || selection.includes(file.path)}
                    onChange={(on) => toggle(file.path, on)}
                  />
                ))}
              </Stack>
            </Box>
          </Stack>
        )
      ) : null}
      {p?.skippedFiles?.length ? <Callout tone="neutral" title="Not captured">{`Binary or oversized: ${p.skippedFiles.join(', ')}`}</Callout> : null}
      <Text weight="semibold">3 · Who and why</Text>
      <WhoFields form={form} edit={edit} />
      <Input label="Name (optional)" placeholder="A generated name otherwise" maxLength={200} value={form.name} onChange={(v) => edit({ name: v })} />
      <Textarea label="Focus (optional)" rows={3} placeholder="What the reviewer should look at first" value={form.instructions} onChange={(v) => edit({ instructions: v })} />
      <Notice />
      <Button
        variant="solid"
        icon="play"
        disabled={!canStart}
        onPress={() =>
          void call(() =>
            plugin.request('review.start', {
              ...captureInput(form, selection),
              ...(form.name.trim() ? { name: form.name.trim() } : {}),
              ...(form.instructions.trim() ? { instructions: form.instructions.trim() } : {}),
              host: reviewer!.host,
              agent: reviewer!.agent,
              ...(form.model.trim() ? { model: form.model.trim() } : {}),
              ...(form.into ? { intoSession: form.into } : {}),
              ...(ready && fp ? { expectedFingerprint: fp.value } : {}),
            }),
          ).then(async (r) => {
            if (!r) return
            set(preview, null)
            set(launch, { ...form, name: '', instructions: '', into: '' })
            go('home')
            set(notice, r.status === 'queued'
              ? { tone: 'success', text: `Sent to ${reviewer!.host}. Its findings appear here when the reviewer publishes.` }
              : { tone: 'warning', text: 'A review started from this workspace is still running; cancel it first to start another.' })
            await refresh()
          })
        }
      >
        Start review
      </Button>
    </Stack>
  )
}

// ---- dispatch dock ------------------------------------------------------------------------------
// One dock sends findings to an agent: at the foot of each review section (its open findings, or
// those ticked in Select mode) and of a finding. Folded it is one line; open it holds the whole
// form; once sent it becomes the agents' status until dismissed.

const MODE_LABEL: Record<DispatchMode, string> = { task: 'Fix', plan: 'Plan', check: 'Check' }
const MODE_ICON: Record<DispatchMode, IconName> = { task: 'wrench', plan: 'file-text', check: 'search' }
const MODES: readonly DispatchMode[] = ['task', 'plan', 'check']

type DockUi = { open: boolean; mode: DispatchMode; prompt: boolean }
const DOCK_FOLDED: DockUi = { open: false, mode: 'task', prompt: false }
const docks = atom<Record<string, DockUi>>({})
const dockPrompts = atom<Record<string, Launch[] | null>>({})
/** The findings each dock last sent: it shows their agents until dismissed. */
const dockSent = atom<Record<string, readonly string[]>>({})
/** `recordId:findingId` of finished agents the person dismissed from a dock. */
const dismissed = atom<readonly string[]>('dismissedTasks', [], { persist: 'workspace' })

const dockOf = (key: string) => read(docks)[key] ?? DOCK_FOLDED
function editDock(key: string, patch: Partial<DockUi>) {
  update(docks, (m) => ({ ...m, [key]: { ...(m[key] ?? DOCK_FOLDED), ...patch } }))
}

async function loadDockPrompt(key: string, ids: readonly string[]) {
  if (!ids.length) return
  const mode = dockOf(key).mode === 'plan' && ids.length < 2 ? 'task' : dockOf(key).mode
  try {
    const { launches } = await plugin.request('dispatch.preview', { ids: [...ids], mode })
    update(dockPrompts, (m) => ({ ...m, [key]: launches }))
  } catch (error) {
    update(dockPrompts, (m) => ({ ...m, [key]: [{ findingIds: [...ids], title: 'Unavailable', prompt: message(error) }] }))
  }
}

const isActive = (t: TaskRow) => t.state === 'running' || t.state === 'pending'
const verbOf = (t: TaskRow | undefined) => (t?.mode === 'check' ? 'Checking' : t?.mode === 'plan' ? 'Planning' : 'Fixing')

const FINDING_TABS: readonly { value: string; label: string; icon: IconName }[] = [
  { value: 'problem', label: 'Problem', icon: 'warning' },
  { value: 'code', label: 'Code', icon: 'code' },
  { value: 'fix', label: 'Fix', icon: 'wrench' },
]

/** Equal columns follow the panel width; zero minimums let labels ellipsize instead of
 *  widening the bar. ListItem makes the icon and truncated label one press target. */
function FindingTabs(): OrcaNode {
  const current = read(findingTab)
  return (
    <Box columns={3} width="100%" minWidth={0} gap="none" radius="md" background="muted">
      {FINDING_TABS.map((t) => (
        <Box key={t.value} minWidth={0} shrink>
          <List label={`${t.label} tab`}>
            <ListItem icon={t.icon} current={t.value === current} onPress={() => set(findingTab, t.value)}>
              <Box minWidth={0} width="100%" gap="xs">
                <Text size="xs" weight={t.value === current ? 'semibold' : 'regular'} truncate>{t.label}</Text>
              </Box>
            </ListItem>
          </List>
        </Box>
      ))}
    </Box>
  )
}

/** A small segmented control: one solid button among ghosts. */
function Segments<T extends string>(props: { value: T; options: readonly { value: T; label: string; icon?: IconName; disabled?: boolean }[]; onChange: (value: T) => void }): OrcaNode {
  return (
    <Box direction="row" gap="xs" padding="xs" radius="md" background="muted" wrap>
      {props.options.map((o) => (
        <Button key={o.value} size="xs" icon={o.icon} variant={o.value === props.value ? 'solid' : 'ghost'} disabled={o.disabled || read(busy)} onPress={() => o.value !== props.value && props.onChange(o.value)}>
          {o.label}
        </Button>
      ))}
    </Box>
  )
}

function Dock(props: { id: string; findings: readonly FindingRow[]; tracked?: readonly string[]; level: 'review' | 'finding'; target?: string }): OrcaNode {
  const s = read(state)
  if (!s) return null
  const key = props.id
  const gone = read(dismissed)
  const watched = props.tracked ?? read(dockSent)[key] ?? []
  const tasks = watched
    .map((id) => ({ id, task: s.tasks[id] }))
    .filter((x): x is { id: string; task: TaskRow } => !!x.task && x.task.state !== 'cancelled' && !gone.includes(`${x.task.recordId}:${x.id}`))
  const active = tasks.filter((x) => isActive(x.task))
  if (active.length) return <DockRunning id={key} level={props.level} active={active} />
  if (tasks.length) return <DockDone id={key} level={props.level} tasks={tasks} />
  if (props.findings.length === 0 && props.level === 'finding') return null
  return <DockForm id={key} level={props.level} findings={props.findings} target={props.target ?? props.findings[0]?.id ?? ''} />
}

function DockRunning(props: { id: string; level: 'review' | 'finding'; active: { id: string; task: TaskRow }[] }): OrcaNode {
  const s = read(state)
  const first = props.active[0]!.task
  const verb = verbOf(first)
  const since = Math.min(...props.active.map((x) => x.task.startedAt ?? Date.now()))
  const findings = s?.findings ?? []
  return (
    <Box border="accent" radius="md" padding="sm" gap="xs" background="card">
      <Row gap="sm" align="center">
        <Spinner label={verb} labelHidden />
        <Box grow shrink minWidth={0}>
          <Text size="sm" weight="semibold" truncate>{`${verb} · ${first.agent ?? 'agent'}`}</Text>
          <Text size="xs" muted>
            {props.level === 'review'
              ? `${props.active.map((x) => SEV_GLYPH[findings.find((f) => f.id === x.id)?.severity ?? ''] ?? '•').join('')} ${props.active.length} · `
              : ''}
            <RelativeTime at={since} format="duration" />
          </Text>
        </Box>
        {s?.capabilities?.focus && first.terminalId ? (
          <IconButton icon="terminal" label="Focus the agent's terminal" variant="ghost" size="sm" onPress={() => void call(() => plugin.request('terminal.focus', { terminalId: first.terminalId! }))} />
        ) : null}
        <ConfirmIcon
          id={`stop:${props.id}`}
          icon="stop"
          label={props.active.length > 1 ? `Stop ${props.active.length} agents` : 'Stop the agent'}
          confirm="Confirm stop"
          onConfirm={async () => {
            for (const x of props.active) await call(() => plugin.request('dispatch.cancel', { recordId: x.task.recordId, findingId: x.id }))
            set(notice, { tone: 'success', text: 'Stopped' })
            await refresh()
          }}
        />
      </Row>
      <Progress label={`${verb} in progress`} labelHidden />
    </Box>
  )
}

function DockDone(props: { id: string; level: 'review' | 'finding'; tasks: { id: string; task: TaskRow }[] }): OrcaNode {
  const s = read(state)
  const failed = props.tasks.filter((x) => x.task.state === 'failed')
  const done = props.tasks.filter((x) => x.task.state === 'done')
  const first = props.tasks[0]!.task
  const closed = done.filter((x) => s?.findings.find((f) => f.id === x.id)?.state === 'fixed').length
  const what =
    first.mode === 'check' ? 'Checked'
      : first.mode === 'plan' ? 'Plan ready'
        : props.level === 'finding' ? (closed ? 'Fixed' : 'Finished')
          : closed ? `${closed} fixed` : `${done.length} finished`
  const title = done.length === 0 ? (failed.length > 1 ? `${failed.length} failed` : 'Failed') : failed.length ? `${what} · ${failed.length} failed` : what
  const ended = Math.max(...props.tasks.map((x) => x.task.endedAt ?? x.task.startedAt ?? 0))
  return (
    <Box border={failed.length ? 'danger' : 'success'} radius="md" padding="sm" gap="xs" background="card">
      <Row gap="sm" align="center">
        <Box grow shrink minWidth={0}>
          <Text size="sm" weight="semibold" tone={failed.length && !done.length ? 'danger' : 'success'} truncate>{title}</Text>
          <Text size="xs" muted>
            {`${first.agent ?? 'agent'}${ended ? ' · ' : ''}`}
            {ended ? <RelativeTime at={ended} /> : null}
          </Text>
        </Box>
        <IconButton icon="close" label="Dismiss" variant="ghost" size="sm" onPress={() => {
          update(dismissed, (list) => [...list.slice(-200), ...props.tasks.map((x) => `${x.task.recordId}:${x.id}`)])
          update(dockSent, (m) => ({ ...m, [props.id]: [] }))
        }} />
      </Row>
      {failed[0]?.task.error ? <Text size="xs" tone="danger">{failed[0].task.error}</Text> : null}
    </Box>
  )
}

function DockForm(props: { id: string; level: 'review' | 'finding'; findings: readonly FindingRow[]; target: string }): OrcaNode {
  const s = read(state)!
  const key = props.id
  const ui = dockOf(key)
  const n = props.findings.length
  const many = n > 1
  const mode: DispatchMode = ui.mode === 'plan' && !many ? 'task' : ui.mode
  const form = read(dispatchForm)
  const agents = s.agents ?? []
  const models = s.capabilities?.models ?? []
  const agent = form.agent || agents[0] || ''
  const ids = props.findings.map((f) => f.id)
  const prompts = read(dockPrompts)[key]
  const reload = () => ui.prompt && void loadDockPrompt(key, ids)
  const steered = props.findings.filter((f) => f.fixChoice === 'steering').length
  const only = props.level === 'finding' ? props.findings[0] : undefined
  const header = (
    <Row gap="xs" align="center">
      <Beaver />
      <Text weight="semibold">Dispatch</Text>
      <Badge tone={n ? 'accent' : 'neutral'}>{props.target}</Badge>
      <Box grow shrink minWidth={0}>
        {ui.open ? null : <Text size="xs" muted truncate>{`${MODE_LABEL[mode]} · ${agent || 'no agent'}`}</Text>}
      </Box>
      <IconButton
        icon={ui.open ? 'collapse' : 'expand'}
        label={ui.open ? 'Fold dispatch' : `Dispatch ${props.target}`}
        variant="ghost"
        size="sm"
        onPress={() => editDock(key, { open: !ui.open })}
      />
    </Row>
  )
  if (!ui.open)
    return (
      <Box border radius="md" padding="sm" background="card">
        {header}
      </Box>
    )
  return (
    <Box border="accent" radius="md" padding="sm" gap="sm" background="card">
      {header}
      <Segments
        value={mode}
        options={MODES.map((m) => ({ value: m, label: MODE_LABEL[m], icon: MODE_ICON[m], disabled: m === 'plan' && !many }))}
        onChange={(m) => {
          editDock(key, { mode: m })
          reload()
        }}
      />
      <Row gap="xs" wrap>
        <Box grow shrink minWidth={120}>
          <Select label="Agent" labelHidden value={agent} options={agents.map((a) => ({ value: a, label: a }))} onChange={(v) => update(dispatchForm, (f) => ({ ...f, agent: v }))} />
        </Box>
        {models.length ? (
          <Box grow shrink minWidth={120}>
            <Select label="Model" labelHidden value={form.model || DEFAULT_BASE} options={[{ value: DEFAULT_BASE, label: 'Agent default' }, ...models.map((m) => ({ value: m, label: m }))]} onChange={(v) => update(dispatchForm, (f) => ({ ...f, model: v === DEFAULT_BASE ? '' : v }))} />
          </Box>
        ) : null}
      </Row>
      {mode === 'check' ? null : only ? (
        <Segments
          value={only.fixChoice}
          options={[
            { value: 'recommended', label: 'Recommended' },
            { value: 'steering', label: 'Steered', icon: 'edit', disabled: !only.hasDirective },
          ]}
          onChange={(choice) => void call(() => plugin.request('finding.fixChoice', { ...versioned(only), choice })).then(async () => {
            await refresh()
            reload()
          })}
        />
      ) : steered ? (
        <Row gap="xs" wrap>
          <Badge tone="accent">{`✎ ${steered} steered`}</Badge>
          {n - steered ? <Badge>{`${n - steered} recommended`}</Badge> : null}
        </Row>
      ) : null}
      <Switch label="New worktree" checked={form.newWorktree} onChange={(v) => update(dispatchForm, (f) => ({ ...f, newWorktree: v }))} />
      <Row gap="xs" align="center">
        <Box grow shrink minWidth={0} align="stretch">
          <Button
            variant="solid"
            icon={MODE_ICON[mode]}
            disabled={read(busy) || n === 0 || !agent}
            onPress={() => void sendDock(key, props.findings, agent, mode)}
          >
            {`${mode === 'check' ? 'Check' : 'Send'}${props.level === 'review' ? ` ${n}` : ''} → ${agent || '…'}`}
          </Button>
        </Box>
        <IconButton
          icon="file-text"
          label="Exact prompt"
          variant={ui.prompt ? 'solid' : 'ghost'}
          size="sm"
          disabled={n === 0}
          onPress={() => {
            editDock(key, { prompt: !ui.prompt })
            if (!ui.prompt) void loadDockPrompt(key, ids)
          }}
        />
      </Row>
      {ui.prompt ? (
        prompts ? (
          <Stack gap="sm">
            {prompts.map((l) => (
              <CodeView key={l.title} code={l.prompt} language="markdown" label={l.title} wrap maxHeight="md" />
            ))}
          </Stack>
        ) : (
          <Skeleton lines={4} label="Loading the prompt" />
        )
      ) : null}
    </Box>
  )
}

async function sendDock(key: string, findings: readonly FindingRow[], agent: string, mode: DispatchMode) {
  const form = read(dispatchForm)
  const r = await call(() =>
    plugin.request('dispatch.send', {
      ids: findings.map((f) => f.id),
      versions: Object.fromEntries(findings.map((f) => [f.id, f.version])),
      agent,
      mode,
      newWorktree: form.newWorktree,
      ...(form.model ? { model: form.model } : {}),
    }),
  )
  if (!r) return
  update(dockSent, (m) => ({ ...m, [key]: findings.map((f) => f.id) }))
  editDock(key, { open: false, prompt: false })
  if (r.failed.length) set(notice, { tone: 'warning', text: `${r.failed[0]!.findingIds.join(', ')} did not start: ${r.failed[0]!.error}` })
  else set(notice, { tone: 'success', text: `${plural(r.started.length, 'agent')} started` })
  set(selected, [])
  set(selecting, null)
  await refresh()
}

// ---- settings -----------------------------------------------------------------------------------

const wholeDays = (value: string) => /^\s*\d+\s*$/.test(value) && Number(value) >= 1

const daysDraft = atom<Record<string, string>>({})

function DaysInput(props: { label: string; settingKey: string; fallback: number }): OrcaNode {
  const settings = read(state)?.settings ?? {}
  const value = read(daysDraft)[props.settingKey] ?? String(settings[props.settingKey] ?? props.fallback)
  const invalid = !wholeDays(value)
  return (
    <Stack gap="xs">
      <Input
        label={props.label}
        value={value}
        invalid={invalid}
        onChange={(v) => update(daysDraft, (d) => ({ ...d, [props.settingKey]: v }))}
        onSubmit={(v) => {
          if (wholeDays(v)) void call(() => plugin.request('settings.update', { [props.settingKey]: Number(v) }), 'Saved').then(refresh)
        }}
      />
      <Text size="sm" tone={invalid ? 'danger' : undefined} muted={!invalid}>
        {invalid ? 'A whole number of days, at least 1.' : 'Whole days. Press Enter to save.'}
      </Text>
    </Stack>
  )
}

const EXPLAINER_OUTPUTS = [
  { value: 'excalidraw', label: 'Diagram board (Excalidraw)', description: 'Flowchart and code panels you can rearrange; opens in Orca with the Excalidraw plugin' },
  { value: 'html', label: 'Page (HTML)', description: 'One self-contained page: call path with real code, diagrams, fix; open it in a browser or share it' },
  { value: 'markdown', label: 'Markdown with Mermaid', description: 'For docs and pull requests; GitHub draws the diagrams' },
]

function SettingsView(): OrcaNode {
  const s = read(state)
  const settings = s?.settings ?? {}
  const save = (patch: Record<string, unknown>, text = 'Saved') => void call(() => plugin.request('settings.update', patch), text).then(refresh)
  const refList = read(refs) ?? []
  const info = read(daemonInfo)
  const inv = read(inventory)
  const base = String(settings.base ?? '')
  const branches = refList.filter((r) => r.kind !== 'tag')
  return (
    <Stack gap="sm">
      <TopBar />
      <Title text="Settings" />
      <Notice />
      <Heading level={3}>Reviews</Heading>
      <Select
        label="Base branch"
        value={base || DEFAULT_BASE}
        options={[
          { value: DEFAULT_BASE, label: "Remote's default branch" },
          ...(base && !branches.some((r) => r.name === base) ? [{ value: base, label: base }] : []),
          ...branches.map((r) => ({ value: r.name, label: r.default ? `${r.name} (default)` : r.name })),
        ]}
        onChange={(v) => save({ base: v === DEFAULT_BASE ? null : v }, 'Base saved')}
      />
      <Select
        label="Default reviewer"
        value={s?.agents[0] ?? ''}
        options={(s?.agents ?? []).map((a) => ({ value: a, label: a }))}
        onChange={(agent) => void call(() => plugin.request('agents.setDefault', { agent }), `${agent} reviews by default`).then(refresh)}
      />
      <Heading level={3}>Retention</Heading>
      <DaysInput label="Keep findings for (days)" settingKey="findingRetentionDays" fallback={30} />
      <DaysInput label="Dissolve reviews after (days)" settingKey="reviewDissolveDays" fallback={15} />
      <Select
        label="Report export language"
        value={String(settings.reportLanguage ?? 'english')}
        options={[{ value: 'english', label: 'English' }, { value: 'french', label: 'Français' }]}
        onChange={(v) => {
          set(exportLanguage, v === 'french' ? 'fr' : 'en')
          save({ reportLanguage: v })
        }}
      />
      <Heading level={3}>Explainers</Heading>
      <Text size="sm" muted>What an agent's visual explainer is written as, besides the explanation in Code. Files go to .code-beaver/explainers/ in the checkout.</Text>
      {EXPLAINER_OUTPUTS.map((o) => {
        const chosen = (settings.explainerOutputs as string[] | undefined) ?? ['html', 'excalidraw']
        return (
          <Checkbox
            key={o.value}
            label={o.label}
            description={o.description}
            checked={chosen.includes(o.value)}
            onChange={(on) => save({ explainerOutputs: EXPLAINER_OUTPUTS.map((x) => x.value).filter((v) => (v === o.value ? on : chosen.includes(v))) })}
          />
        )
      })}
      <Heading level={3}>Data</Heading>
      <KeyValue
        items={[
          { label: 'Checkout', value: s?.scope.canonicalDirectory ?? '', code: true },
          { label: 'Branch', value: s ? branchOf(s) : '' },
          ...(info?.database ? [{ label: 'Database', value: String(info.database), code: true }] : []),
        ]}
      />
      {inv && read(confirming) === 'reset' ? (
        <Callout tone={inv.blocked ? 'warning' : 'danger'} title={inv.blocked ? 'Reset blocked' : 'Reset deletes'}>
          {inv.blocked
            ? 'A review or patch is still in progress; cancel or settle it first.'
            : `${plural(inv.checkoutFindings, 'finding')} and ${plural(inv.checkoutReviews, 'review')} of this checkout. ${inv.deletionScope}`}
        </Callout>
      ) : null}
      <Row wrap gap="xs">
        <ConfirmButton
          id="reset"
          icon="delete"
          label="Reset this checkout"
          confirm="Confirm reset"
          onArm={() => call(() => plugin.request('maintenance.inspect')).then((r) => set(inventory, r ?? null))}
          disabled={read(confirming) === 'reset' && (!inv || inv.blocked)}
          onConfirm={() => {
            const token = read(inventory)?.token
            if (!token) return
            return call(() => plugin.request('maintenance.reset', { token }), 'This checkout was reset').then(refresh)
          }}
        />
        <ConfirmButton
          id="purge"
          icon="delete"
          label="Purge"
          confirm="Confirm purge"
          onConfirm={() => call(() => plugin.request('data.purge'), "This checkout's data was purged").then(refresh)}
        />
      </Row>
      <Text size="sm" muted>Both delete only this checkout's Code Beaver records — never source, exported reports or deferred issues. Purge skips the inventory check.</Text>
      <Heading level={3}>Daemon</Heading>
      {info ? (
        info.error ? (
          <Callout tone="danger" title="Daemon unavailable">{String(info.error)}</Callout>
        ) : (
          <KeyValue
            items={[
              { label: 'Version', value: String(info.version ?? '') },
              { label: 'Protocol', value: String(info.protocol ?? '') },
              { label: 'PID', value: String(info.pid ?? '') },
              { label: 'Socket', value: String(info.socket ?? ''), code: true },
              { label: 'Binary', value: String(info.binary ?? ''), code: true },
            ]}
          />
        )
      ) : (
        <Skeleton lines={3} label="Loading daemon status" />
      )}
    </Stack>
  )
}

// ---- app ----------------------------------------------------------------------------------------

const VIEWS: Record<Route, () => OrcaNode> = {
  home: Home, finding: FindingView, review: ReviewView, launch: Launcher, settings: SettingsView,
}

function App(): OrcaNode {
  const current = read(route)
  const View = VIEWS[current] ?? Home
  if (current === 'home' || !read(loadError)) return <View />
  // A detail view whose daemon went away says so above what it still shows.
  return (
    <Stack gap="sm">
      <Problem />
      <View />
    </Stack>
  )
}

export default App
