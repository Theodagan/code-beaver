import { batch, createSignal } from "solid-js"
import type { CheckoutSnapshot, WorkspaceRpc } from "./workspace-controller"
import { errorMessage } from "../shared/error-message.ts"

export interface DirectiveDraft {
  checkoutId: string
  directory: string
  sessionID: string
  findingId: string
  text: string
  version: number
  epoch: number
  expiresAt: number
  sequence: number
  status: "pending" | "saving" | "failed" | "conflict"
  message?: string
}

/** Mounted-workspace drafts. Failed saves are retained, not automatically retried. */
export function createDirectiveDrafts(
  rpc: WorkspaceRpc,
  changed: () => void,
  acknowledge: (draft: DirectiveDraft, result: Awaited<ReturnType<WorkspaceRpc["finding.directive"]>>) => void,
  now = Date.now,
) {
  const [records, setRecords] = createSignal<Record<string, DirectiveDraft>>({})
  const key = (checkoutId: string, findingId: string) => JSON.stringify([checkoutId, findingId])
  let sequence = 0
  let flight: Promise<void> | undefined
  let expiryTimer: ReturnType<typeof setTimeout> | undefined
  let disposed = false

  function replace(next: Record<string, DirectiveDraft>) {
    setRecords(next)
    if (expiryTimer) clearTimeout(expiryTimer)
    const deadlines = Object.values(next).map((draft) => draft.expiresAt)
    if (!disposed && deadlines.length) {
      expiryTimer = setTimeout(expire, Math.max(1, Math.min(60_000, ...deadlines.map((at) => at - now()))))
      expiryTimer.unref?.()
    }
    if (!disposed) changed()
  }

  function expire() {
    replace(Object.fromEntries(Object.entries(records()).filter(([, draft]) => draft.expiresAt > now())))
  }

  function get(checkoutId: string | undefined, findingId: string) {
    return checkoutId ? records()[key(checkoutId, findingId)] : undefined
  }

  function reconcile(state: CheckoutSnapshot) {
    const next = { ...records() }
    let modified = false
    for (const [id, draft] of Object.entries(next)) {
      if (
        draft.expiresAt <= now() ||
        (draft.checkoutId === state.checkoutId &&
          (draft.epoch !== (state.epoch ?? 0) || !state.findings.some((finding) => finding.id === draft.findingId)))
      ) {
        delete next[id]
        modified = true
      } else if (draft.checkoutId === state.checkoutId && draft.status !== "saving") {
        const finding = state.findings.find((item) => item.id === draft.findingId)!
        if ((finding.version !== draft.version || finding.state !== "open") && draft.status !== "conflict") {
          next[id] = {
            ...draft,
            status: "conflict",
            message: "Server instructions changed. Compare and explicitly resolve this draft.",
          }
          modified = true
        }
      }
    }
    if (modified) replace(next)
  }

  function edit(state: CheckoutSnapshot, sessionID: string, findingId: string, text: string) {
    const finding = state.findings.find((item) => item.id === findingId)
    if (!state.checkoutId || !state.canonicalDirectory || finding?.state !== "open") return
    const previous = get(state.checkoutId, findingId)
    const expiresAt =
      previous?.expiresAt ??
      Math.max(
        0,
        ...state.reviews
          .filter((review) => finding.occurrences.some((occurrence) => occurrence.reviewId === review.id))
          .map((review) => review.expiresAt),
      )
    if (expiresAt <= now()) return
    const conflict = previous?.status === "conflict" || (previous && previous.version !== finding.version)
    replace({
      ...records(),
      [key(state.checkoutId, findingId)]: {
        checkoutId: state.checkoutId,
        directory: state.canonicalDirectory,
        sessionID,
        findingId,
        text,
        version: previous?.version ?? finding.version,
        epoch: state.epoch ?? 0,
        expiresAt,
        sequence: ++sequence,
        status: conflict ? "conflict" : "pending",
        ...(conflict ? { message: previous?.message } : {}),
      },
    })
  }

  function discard(checkoutId: string, findingId: string) {
    const draft = get(checkoutId, findingId)
    if (draft?.status === "saving") return false
    const next = { ...records() }
    delete next[key(checkoutId, findingId)]
    replace(next)
    return true
  }

  function retry(state: CheckoutSnapshot, sessionID: string, findingId: string, expectedVersion?: number) {
    const draft = get(state.checkoutId, findingId)
    const finding = state.findings.find((item) => item.id === findingId)
    if (!draft || draft.status === "saving" || finding?.state !== "open" || draft.expiresAt <= now()) return false
    // A conflict must be approved against the version actually shown to the user.
    if (draft.status === "conflict" && expectedVersion !== finding.version) return false
    replace({
      ...records(),
      [key(draft.checkoutId, findingId)]: {
        ...draft,
        sessionID,
        version: expectedVersion ?? draft.version,
        status: "pending",
        message: undefined,
      },
    })
    return true
  }

  async function save(id: string, draft: DirectiveDraft) {
    replace({ ...records(), [id]: { ...draft, status: "saving", message: undefined } })
    try {
      const current = await rpc["state.get"]({ sessionID: draft.sessionID })
      if (!records()[id] || records()[id].epoch !== draft.epoch) return
      if ((current.epoch ?? 0) !== draft.epoch) {
        discardExpired(id)
        return
      }
      if (draft.expiresAt <= now()) {
        expire()
        return
      }
      if (current.checkoutId !== draft.checkoutId || current.canonicalDirectory !== draft.directory)
        throw new Error("Draft session moved to another checkout")
      const finding = current.findings.find((item) => item.id === draft.findingId)
      if (!finding) {
        discardExpired(id)
        return
      }
      if (finding.version !== draft.version || finding.state !== "open") {
        fail(id, draft, "conflict", "Server instructions changed. Compare and explicitly resolve this draft.")
        return
      }
      const result = await rpc["finding.directive"]({
        sessionID: draft.sessionID,
        expectedRevision: current.revision,
        expectedEpoch: draft.epoch,
        expectedCheckoutId: draft.checkoutId,
        findingId: draft.findingId,
        kind: draft.text === finding.proposedFix ? "proposed" : "custom",
        text: draft.text,
      })
      const latest = records()[id]
      if (!latest || latest.epoch !== draft.epoch) return
      batch(() => {
        // Publish the saved text before dropping its draft overlay. The next full
        // refresh may arrive later, while the user is still editing.
        acknowledge(draft, result)
        if (latest.sequence === draft.sequence) discardExpired(id)
        else if (latest.version === draft.version) {
          replace({ ...records(), [id]: { ...latest, version: result.finding.version, status: "pending" } })
        }
      })
    } catch (cause) {
      fail(id, draft, "failed", errorMessage(cause))
    }
  }

  function discardExpired(id: string) {
    const next = { ...records() }
    delete next[id]
    replace(next)
  }

  function fail(id: string, attempted: DirectiveDraft, status: "failed" | "conflict", message: string) {
    const latest = records()[id]
    if (latest && latest.version === attempted.version) replace({ ...records(), [id]: { ...latest, status, message } })
  }

  async function flush(checkoutId?: string): Promise<boolean> {
    expire()
    if (flight) await flight
    // Failed/conflicting records are excluded. Only explicit retry makes them pending.
    flight = (async () => {
      while (!disposed) {
        const pending = Object.entries(records()).find(([, draft]) => draft.status === "pending")
        if (!pending) break
        await save(...pending)
      }
    })()
    const current = flight
    try {
      await current
    } finally {
      if (flight === current) flight = undefined
    }
    return !Object.values(records()).some((draft) => !checkoutId || draft.checkoutId === checkoutId)
  }

  return {
    get,
    records,
    edit,
    reconcile,
    retry,
    discard,
    flush,
    dispose() {
      disposed = true
      if (expiryTimer) clearTimeout(expiryTimer)
      setRecords({})
    },
  }
}
