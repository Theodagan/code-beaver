import type { CheckoutSettings, ReviewFinding, ReviewSnapshot } from "../../contracts/review"
import type { CheckoutSnapshot } from "./workspace-controller"

export function displayPreferences(settings?: CheckoutSettings) {
  return { mascot: settings?.display?.mascot ?? true, motion: settings?.display?.motion ?? true }
}

export function reviewPresentation(snapshot?: CheckoutSnapshot, loading = false, error?: string, now = Date.now()) {
  if (error)
    return {
      kind: "error",
      label: snapshot ? "Refresh failed · retained results" : "Workspace unavailable",
      message: error,
      active: false,
    }
  if (loading || !snapshot)
    return { kind: "loading", label: "Loading workspace", message: "Reading retained review records…", active: true }
  const request = [...(snapshot.reviewRequests ?? [])].sort((a, b) => b.createdAt - a.createdAt)[0]
  const active = (snapshot.reviewRequests ?? []).filter((r) => ["queued", "running"].includes(r.status))
  if (active.length) {
    const latest = [...active].sort((a, b) => b.createdAt - a.createdAt)[0]
    return {
      kind: "running",
      label: `${latest.status === "queued" ? "Queued" : "Review running"} · ${latest.scope}`,
      message: latest.message,
      active: true,
      requestId: latest.id,
    }
  }
  if (request && ["failed", "uncertain", "cancelled"].includes(request.status))
    return { kind: request.status, label: `Review ${request.status}`, message: request.message, active: false }
  const review = snapshot.reviews.filter((r) => r.expiresAt > now).sort((a, b) => b.createdAt - a.createdAt)[0]
  if (review)
    return {
      kind: "results",
      label: "Retained results",
      message: `Snapshot ${review.id} · ${review.scope.mode}`,
      active: false,
    }
  if (snapshot.reviews.length || request?.status === "completed")
    return {
      kind: "unavailable",
      label: "Review results unavailable",
      message: "No retained snapshot is available. Start a new review explicitly.",
      active: false,
    }
  if (snapshot.findings.length)
    return {
      kind: "results",
      label: "Checkout findings",
      message: "No retained captured snapshot available.",
      active: false,
    }
  return {
    kind: "new",
    label: "Not reviewed yet",
    message: "Choose a scope, then review captured changes.",
    active: false,
  }
}

export type ReviewStatus = ReturnType<typeof reviewPresentation>

export function retainedEvidence(reviews: readonly ReviewSnapshot[], findingId: string, now = Date.now()) {
  return [...reviews]
    .filter((r) => r.expiresAt > now && !!r.capturedPatch.trim() && r.findings.some((f) => f.id === findingId))
    .sort((a, b) => b.createdAt - a.createdAt)[0]
}

/** Line ranges keep the prototype's en dash ("244–268"). */
export function lineRange(line: ReviewFinding["line"]) {
  return String(line).replace(/(\d)\s*-\s*(\d)/, "$1–$2")
}
