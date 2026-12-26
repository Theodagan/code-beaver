export type Severity = 'High' | 'Medium' | 'Low'

/** A finding as `state.get` lists it. */
export type FindingRow = {
  id: string
  state: string
  severity: Severity
  title: string
  file: string
  line: number | string
  version: number
}

/** A finding as `finding.get` answers it. */
export type FindingDetail = FindingRow & {
  context: string
  problem: string
  violation: string
  proposedFix: string
  fixChoice?: string
  directive?: { text: string } | null
  assessment?: { outcome: string; explanation?: string | null } | null
}

export type ReviewRequest = {
  id: string
  name?: string | null
  status: string
  message: string
}

export type Snapshot = {
  checkoutId: string
  scopeRef: string
  epoch: number
  findings: FindingRow[]
  requests: ReviewRequest[]
}

export type View =
  | { status: 'loading' }
  | { status: 'unavailable'; message: string }
  | { status: 'ready'; snapshot: Snapshot }

export type Notice = { text: string; isError: boolean }

/** A reviewer subagent this mod knows: what to settle when its turn ends. */
export type Reviewer =
  | { kind: 'review'; requestId: string; directory: string }
  | { kind: 'check'; terminalId: string; directory: string }

/** A fix sent to this session, settled when the turn that took it ends. */
export type FixTask = { terminalId: string; prompt: string; directory: string; turnId?: string }

declare module 'claude-code' {
  interface PluginState {
    'code-beaver': {
      view: Shaped<View>
      detail: Shaped<FindingDetail | null>
      notice: Shaped<Notice | null>
      note: string
      companion: boolean
      scope: string
      reviewers: Shaped<Record<string, Reviewer>>
      fixes: Shaped<FixTask[]>
    }
  }
}
