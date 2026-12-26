// The pane's drawing: a list of open findings, or one finding with its actions.

import type { ElementTable } from 'claude-code'

import type { FindingDetail, FindingRow, Notice, Severity, View } from '../types'

export const SCOPES = [
  { value: 'uncommitted', label: 'Uncommitted changes' },
  { value: 'all-vs-base', label: 'Everything vs base' },
  { value: 'committed-vs-base', label: 'Commits vs base' },
  { value: 'snapshot', label: 'Code as it is (no diff)' },
] as const

const ORDER: Record<Severity, number> = { High: 0, Medium: 1, Low: 2 }
const COLOR: Record<Severity, 'error' | 'warning' | undefined> = {
  High: 'error',
  Medium: 'warning',
  Low: undefined,
}

/** Open findings, High first. */
export function openFindings(findings: readonly FindingRow[]): FindingRow[] {
  return findings
    .filter(f => f.state === 'open')
    .sort((a, b) => ORDER[a.severity] - ORDER[b.severity] || a.id.localeCompare(b.id))
}

export function lineText(line: number | string): string {
  return typeof line === 'number' ? String(Math.trunc(line)) : line
}

export type Actions = {
  select: (id: string) => void
  back: () => void
  refresh: () => void
  review: () => void
  cancel: (requestId: string) => void
  nextScope: () => void
  setNote: (note: string) => void
  fix: (finding: FindingDetail) => void
  check: (finding: FindingDetail) => void
  defer: (finding: FindingDetail) => void
  ignore: (finding: FindingDetail) => void
  resolve: (finding: FindingDetail) => void
}

export type Model = {
  view: View
  detail: FindingDetail | null
  notice: Notice | null
  note: string
  scope: string
  isCompanion: boolean
}

export function draw(ui: ElementTable, model: Model, act: Actions) {
  const { Box, Text, Button } = ui
  const { view, detail, notice } = model

  const banner = notice && (
    <Text color={notice.isError ? 'error' : 'success'} wrap="wrap">
      {notice.text}
    </Text>
  )

  if (view.status !== 'ready') {
    return (
      <Box flexDirection="column" gap={1}>
        <Text wrap="wrap">{view.status === 'loading' ? 'Loading findings…' : view.message}</Text>
        {banner}
        <Button key="refresh" label="Retry" hotkey="r" onPress={act.refresh} />
      </Box>
    )
  }

  if (detail) return drawDetail(ui, model, detail, act, banner)

  const { snapshot } = view
  const findings = openFindings(snapshot.findings)
  const active = snapshot.requests.filter(r => ['queued', 'running', 'uncertain'].includes(r.status))
  const branch = snapshot.scopeRef.replace(/^refs\/heads\//, '')
  const scopeLabel = SCOPES.find(s => s.value === model.scope)?.label ?? model.scope

  return (
    <Box flexDirection="column" gap={1}>
      <Text bold>
        {findings.length} open · {branch}
      </Text>
      {model.isCompanion && <Text dimColor>Runs reviews started in Orca.</Text>}
      {banner}
      <Box flexDirection="column">
        {findings.length === 0 && <Text dimColor>No open findings.</Text>}
        {findings.map(f => (
          <Box key={f.id} flexDirection="row" gap={1}>
            <Text color={COLOR[f.severity]}>{f.severity.padEnd(6)}</Text>
            <Button key={`open-${f.id}`} plain onPress={() => act.select(f.id)}>
              {`${f.id} ${f.title}`}
            </Button>
          </Box>
        ))}
      </Box>
      {active.map(r => (
        <Box key={r.id} flexDirection="column">
          <Text wrap="wrap" dimColor>
            Review {r.name ?? r.status}: {r.message}
          </Text>
          <Button key={`cancel-${r.id}`} label="Cancel review" onPress={() => act.cancel(r.id)} />
        </Box>
      ))}
      <Box flexDirection="row" gap={1} flexWrap="wrap">
        <Button key="review" label="Review" hotkey="v" variant="primary" onPress={act.review} />
        <Button key="scope" label={`Scope: ${scopeLabel}`} hotkey="o" onPress={act.nextScope} />
        <Button key="refresh" label="Refresh" hotkey="r" onPress={act.refresh} />
      </Box>
    </Box>
  )
}

function drawDetail(
  ui: ElementTable,
  model: Model,
  f: FindingDetail,
  act: Actions,
  banner: unknown,
) {
  const { Box, Text, Button } = ui
  const isOpen = f.state === 'open'
  const field = (name: string, value: string | undefined) =>
    value ? (
      <Box flexDirection="column">
        <Text dimColor>{name}</Text>
        <Text wrap="wrap">{value}</Text>
      </Box>
    ) : null
  const assessment = f.assessment
    ? `${f.assessment.outcome}${f.assessment.explanation ? `: ${f.assessment.explanation}` : ''}`
    : undefined

  return (
    <Box flexDirection="column" gap={1}>
      <Button key="back" label="Back" hotkey="b" onPress={act.back} />
      <Box flexDirection="column">
        <Text bold wrap="wrap">
          {f.id} · {f.severity} · {f.title}
        </Text>
        <Text dimColor wrap="wrap">
          {f.file}:{lineText(f.line)} · {f.state} · v{f.version}
        </Text>
      </Box>
      {banner as never}
      {field('Problem', f.problem)}
      {field('Evidence', f.context)}
      {field('Rule', f.violation)}
      {field('Recommended fix', f.proposedFix)}
      {field(f.fixChoice === 'steering' ? 'Your steering (sent by Fix)' : 'Your steering', f.directive?.text)}
      {field('Last check', assessment)}
      {isOpen && 'Input' in ui && (
        <ui.Input
          key="note"
          label="Note "
          placeholder="optional, for Defer, Ignore or Resolve"
          value={model.note}
          onInput={act.setNote}
          onSubmit={act.setNote}
        />
      )}
      {isOpen && (
        <Box flexDirection="row" gap={1} flexWrap="wrap">
          <Button key="fix" label="Fix" hotkey="f" variant="primary" onPress={() => act.fix(f)} />
          <Button key="check" label="Check" hotkey="c" onPress={() => act.check(f)} />
          <Button key="defer" label="Defer" hotkey="d" onPress={() => act.defer(f)} />
          <Button key="ignore" label="Ignore" hotkey="i" onPress={() => act.ignore(f)} />
          <Button key="resolve" label="Resolve" hotkey="s" onPress={() => act.resolve(f)} />
        </Box>
      )}
    </Box>
  )
}
