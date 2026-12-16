import { createSignal } from "solid-js"
import type {
  BrowserReviewLink,
  PatchAttempt,
  ReviewFinding,
  ReviewRequest,
  ReviewSnapshot,
  CheckoutSettings,
  FixChoice,
} from "../../contracts/review"
import { createWorkspaceState } from "./workspace.ts"
import { createDirectiveDrafts } from "./directive-drafts.ts"
import { errorMessage } from "../shared/error-message.ts"

export interface CheckoutSnapshot {
  scopeRef?: string
  revision: number
  findings: ReviewFinding[]
  reviews: ReviewSnapshot[]
  dispatches: unknown[]
  checkoutId?: string
  canonicalDirectory?: string
  reviewRequests?: ReviewRequest[]
  patchAttempts?: PatchAttempt[]
  browserReviews?: BrowserReviewLink[]
  epoch?: number
  settings?: CheckoutSettings
}

export interface WorkspaceRpc {
  "state.get": (input: { sessionID: string }) => Promise<CheckoutSnapshot>
  "finding.directive": (input: {
    expectedCheckoutId?: string
    sessionID: string
    expectedRevision: number
    expectedEpoch?: number
    findingId: string
    kind: "proposed" | "custom"
    text: string
  }) => Promise<{ revision: number; finding: ReviewFinding }>
  "finding.fixChoice": (input: {
    expectedCheckoutId?: string
    sessionID: string
    findingId: string
    choice: FixChoice
    expectedVersion: number
  }) => Promise<{ revision: number; finding: ReviewFinding }>
  "finding.disposition": (input: {
    expectedCheckoutId?: string
    sessionID: string
    expectedRevision: number
    findingId: string
    expectedVersion: number
    state: "fixed" | "ignored" | "deferred" | "open"
    reason?: string
  }) => Promise<{ revision: number; finding: ReviewFinding }>
}

export function createWorkspaceController(rpc: WorkspaceRpc, now = Date.now) {
  const workspace = createWorkspaceState()
  const [sessionID, setSessionID] = createSignal<string>()
  const [revision, setRevision] = createSignal(0)
  const [busy, setBusy] = createSignal(false)
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const [snapshot, setSnapshot] = createSignal<CheckoutSnapshot>()
  const selectionCache = new Map<string, { ids: string[]; inspectedId?: string; epoch: number }>()
  const drafts = createDirectiveDrafts(
    rpc,
    project,
    (draft, result) => {
      const state = snapshot()
      if (
        !state ||
        state.checkoutId !== draft.checkoutId ||
        (state.epoch ?? 0) !== draft.epoch ||
        result.revision < revision()
      )
        return
      setSnapshot({
        ...state,
        revision: result.revision,
        findings: state.findings.map((finding) => (finding.id === result.finding.id ? result.finding : finding)),
      })
      setRevision(result.revision)
    },
    now,
  )
  let draftTimer: ReturnType<typeof setTimeout> | undefined

  function project() {
    const state = snapshot()
    if (!state) return
    const text = Object.fromEntries(
      Object.values(drafts.records())
        .filter((draft) => draft.checkoutId === state.checkoutId && draft.expiresAt > now())
        .map((draft) => [draft.findingId, draft.text]),
    )
    workspace.reconcile(state.findings, text)
  }

  let generation = 0
  let refreshNumber = 0
  let disposed = false
  // Set when the session's checkout may have changed under us: until a read succeeds, a failed
  // refresh must not leave the previous checkout's review on screen.
  let scopeSuspect = false
  async function refresh(nextSession = sessionID()) {
    if (!nextSession || disposed || nextSession !== sessionID()) return
    const token = generation
    const read = ++refreshNumber
    if (!snapshot()) setLoading(true)
    try {
      const incoming = await rpc["state.get"]({ sessionID: nextSession })
      incoming.reviewRequests = incoming.reviewRequests?.filter((request) => request.sessionId === nextSession)
      if (disposed || token !== generation || read !== refreshNumber || nextSession !== sessionID()) return
      const current = snapshot()
      const mounted = !!current && current.checkoutId === incoming.checkoutId
      if (current && !mounted) {
        generation += 1
        workspace.selectFindings([])
        workspace.setInspectedId(undefined)
        workspace.reconcile([])
      }
      const incomingEpoch = incoming.epoch ?? 0
      // A stale read from before a purge carries an older epoch for the same
      // checkout: never adopt it. An advanced epoch means the server reset the
      // checkout (purge), so its state is authoritative even at revision 0.
      if (mounted && incomingEpoch < (current.epoch ?? 0)) return
      if (mounted && incomingEpoch === (current.epoch ?? 0) && incoming.revision < revision()) return
      const cached = incoming.checkoutId ? selectionCache.get(incoming.checkoutId) : undefined
      const reset = mounted && incomingEpoch !== (current.epoch ?? 0)
      if (reset || (cached && cached.epoch !== incomingEpoch)) {
        if (incoming.checkoutId) selectionCache.delete(incoming.checkoutId)
        workspace.selectFindings([])
        workspace.setInspectedId(undefined)
        workspace.reconcile([])
      }
      const selection = incoming.checkoutId ? selectionCache.get(incoming.checkoutId) : undefined
      const firstCheckoutRead = !current || !mounted
      setSnapshot(incoming)
      drafts.reconcile(incoming)
      project()
      if (firstCheckoutRead) {
        if (selection) {
          workspace.selectFindings(selection.ids)
          workspace.setInspectedId(selection.inspectedId)
        }
      }
      setRevision(incoming.revision)
      setError(undefined)
      scopeSuspect = false
    } catch (cause) {
      if (!disposed && token === generation && read === refreshNumber) {
        if (scopeSuspect) clearView()
        setError(errorMessage(cause))
      }
    } finally {
      if (!disposed && token === generation && read === refreshNumber) setLoading(false)
    }
  }

  function navigate(nextSession?: string) {
    if (nextSession === sessionID()) return
    generation += 1
    const current = snapshot()
    if (current?.checkoutId)
      selectionCache.set(current.checkoutId, {
        ids: [...workspace.selectedIds()],
        inspectedId: workspace.inspectedId(),
        epoch: current.epoch ?? 0,
      })
    if (current) void drafts.flush(current.checkoutId)
    refreshNumber += 1
    setSessionID(nextSession)
    setBusy(false)
    setLoading(Boolean(nextSession))
    clearView()
    setError(undefined)
    scopeSuspect = Boolean(nextSession)
    if (nextSession) void refresh(nextSession)
  }

  function clearView() {
    setRevision(0)
    workspace.selectFindings([])
    workspace.setInspectedId(undefined)
    workspace.reconcile([])
    setSnapshot(undefined)
  }

  /**
   * The current session now points at another directory or worktree. Drop everything shown for the
   * old checkout immediately and re-read, instead of waiting for the next poll.
   */
  function rescope() {
    const sid = sessionID()
    if (!sid || disposed) return
    generation += 1
    const current = snapshot()
    if (current?.checkoutId)
      selectionCache.set(current.checkoutId, {
        ids: [...workspace.selectedIds()],
        inspectedId: workspace.inspectedId(),
        epoch: current.epoch ?? 0,
      })
    if (current) void drafts.flush(current.checkoutId)
    refreshNumber += 1
    setBusy(false)
    setLoading(true)
    clearView()
    setError(undefined)
    scopeSuspect = true
    void refresh(sid)
  }

  function editDirective(findingId: string, text: string) {
    const sid = sessionID()
    const state = snapshot()
    const finding = workspace.findings().find((finding) => finding.id === findingId)
    if (!sid || !state || !finding || finding.state !== "open") return
    if (workspace.fixDirectives()[findingId] === text) return
    drafts.edit(state, sid, findingId, text)
    if (draftTimer) clearTimeout(draftTimer)
    draftTimer = setTimeout(() => {
      void flushDrafts()
    }, 250)
  }

  async function flushDrafts(): Promise<boolean> {
    if (draftTimer) clearTimeout(draftTimer)
    const saved = await drafts.flush(snapshot()?.checkoutId)
    await refresh()
    return saved
  }

  async function saveDirective(findingId: string, text: string) {
    const sid = sessionID()
    const state = snapshot()
    if (!sid || !state || busy()) return false
    if (!drafts.get(state.checkoutId, findingId)) editDirective(findingId, text)
    if (!drafts.retry(state, sid, findingId)) return false
    return flushDrafts()
  }

  async function resolveDraft(findingId: string, expectedVersion: number) {
    const sid = sessionID()
    const state = snapshot()
    if (!sid || !state || !drafts.retry(state, sid, findingId, expectedVersion)) return false
    return flushDrafts()
  }

  function discardDraft(findingId: string) {
    const checkoutId = snapshot()?.checkoutId
    if (checkoutId) drafts.discard(checkoutId, findingId)
  }

  async function disposition(findingId: string, state: "ignored" | "deferred" | "open", reason?: string) {
    const sid = sessionID()
    const finding = workspace.findings().find((item) => item.id === findingId)
    if (!sid || !finding || busy()) return
    const token = generation
    setBusy(true)
    try {
      const result = await rpc["finding.disposition"]({
        expectedCheckoutId: snapshot()?.checkoutId,
        sessionID: sid,
        expectedRevision: revision(),
        findingId,
        expectedVersion: finding.version,
        state,
        ...(reason === undefined ? {} : { reason }),
      })
      if (disposed || token !== generation) return
      if (result.revision < revision()) {
        await refresh(sid)
        return
      }
      setRevision(result.revision)
      await refresh(sid)
    } catch (cause) {
      if (disposed || token !== generation) return
      await refresh(sid)
      if (disposed || token !== generation) return
      setError(errorMessage(cause))
    } finally {
      if (!disposed && token === generation) setBusy(false)
    }
  }

  /**
   * Chooses which fix a dispatch sends. Pending steering is saved first (saving new steering
   * already selects it), then the choice is version-guarded against the refreshed finding.
   */
  async function fixChoice(findingId: string, choice: FixChoice) {
    const sid = sessionID()
    if (!sid || busy()) return false
    const token = generation
    if (!(await flushDrafts())) return false
    const finding = workspace.findings().find((item) => item.id === findingId)
    if (disposed || token !== generation || !finding || finding.state !== "open") return false
    if (finding.fixChoice === choice) return true
    if (choice === "steering" && !finding.directive?.text.trim()) return false
    setBusy(true)
    try {
      const result = await rpc["finding.fixChoice"]({
        expectedCheckoutId: snapshot()?.checkoutId,
        sessionID: sid,
        findingId,
        choice,
        expectedVersion: finding.version,
      })
      if (disposed || token !== generation) return false
      if (result.revision >= revision()) setRevision(result.revision)
      await refresh(sid)
      return true
    } catch (cause) {
      if (disposed || token !== generation) return false
      await refresh(sid)
      if (!disposed && token === generation) setError(errorMessage(cause))
      return false
    } finally {
      if (!disposed && token === generation) setBusy(false)
    }
  }

  return {
    ...workspace,
    sessionID,
    fixChoice,
    revision,
    busy,
    loading,
    error,
    snapshot,
    refresh,
    navigate,
    rescope,
    saveDirective,
    draftFor: (findingId: string) => drafts.get(snapshot()?.checkoutId, findingId),
    resolveDraft,
    discardDraft,
    disposition,
    editDirective,
    flushDrafts,
    dispose() {
      disposed = true
      generation += 1
      if (draftTimer) clearTimeout(draftTimer)
      drafts.dispose()
    },
  }
}
