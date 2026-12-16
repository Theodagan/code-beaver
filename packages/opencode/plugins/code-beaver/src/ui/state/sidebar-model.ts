import type { ReviewFinding, ReviewRequest, ReviewSnapshot, Severity } from "../../contracts/review"
import type { CheckoutSnapshot } from "./workspace-controller"

/**
 * Wireframe S: Summary (a published review), Launcher (none yet, or `New review ▸`),
 * Running (the launcher card while a request is active) and Failed (the summary card's
 * error state). Quick dispatch overlays Summary while findings are selected.
 */
export type SidebarMode = "loading" | "summary" | "launcher" | "running" | "failed" | "empty"

export type PresentationState = "loading" | "running" | "failed" | "open" | "empty"

/** Current actionable state, independent of deliberately retained historical reports. */
export function presentationState(input: {
  snapshot?: CheckoutSnapshot
  loading: boolean
  failure?: unknown
}): PresentationState {
  if (input.failure) return "failed"
  if (!input.snapshot || input.loading) return "loading"
  if (activeRequest(input.snapshot)) return "running"
  return openFindings(input.snapshot.findings).length ? "open" : "empty"
}

/** The stored report's optional sections (older publications carry fewer). */
export type StoredReview = ReviewSnapshot & {
  steering?: { status?: "Pass" | "Warn" | "Fail"; note?: string; detected?: boolean }
  changes?: { file: string; purpose: string }[]
}

export function latestReview(snapshot: CheckoutSnapshot | undefined, now = Date.now()): StoredReview | undefined {
  return [...(snapshot?.reviews ?? [])]
    .filter((review) => review.expiresAt > now)
    .sort((a, b) => b.createdAt - a.createdAt)[0] as StoredReview | undefined
}

export function publicationOpenCounts(review: StoredReview, findings: readonly ReviewFinding[]) {
  const ids = new Set(review.summary.findingIds)
  return severityCounts(findings.filter((finding) => ids.has(finding.id)))
}

/** Calendar-month cutoff, clamped at month end, rather than an approximate 90-day deadline. */
export function relativePublicationAge(createdAt: number, now: number): string {
  const date = new Date(createdAt)
  const cutoff = new Date(createdAt)
  cutoff.setDate(1)
  cutoff.setMonth(cutoff.getMonth() + 3)
  const lastDay = new Date(cutoff.getFullYear(), cutoff.getMonth() + 1, 0).getDate()
  cutoff.setDate(Math.min(date.getDate(), lastDay))
  if (now >= cutoff.getTime()) return `${String(date.getMonth() + 1).padStart(2, "0")}/${date.getFullYear()}`
  const minutes = Math.floor(Math.max(0, now - createdAt) / 60_000)
  if (!minutes) return "<1min"
  if (minutes < 60) return `${minutes}min`
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`
  const days = Math.floor(minutes / 1440)
  if (days < 7) return `${days}j`
  // Completed calendar months (the date cutoff above handles three months).
  let months = (new Date(now).getFullYear() - date.getFullYear()) * 12 + new Date(now).getMonth() - date.getMonth()
  const anniversary = new Date(createdAt)
  anniversary.setDate(1)
  anniversary.setMonth(anniversary.getMonth() + months)
  anniversary.setDate(
    Math.min(date.getDate(), new Date(anniversary.getFullYear(), anniversary.getMonth() + 1, 0).getDate()),
  )
  if (now < anniversary.getTime()) months -= 1
  return months > 0 ? `${months}m` : `${Math.floor(days / 7)}w`
}

export function activeRequest(snapshot: CheckoutSnapshot | undefined): ReviewRequest | undefined {
  return [...(snapshot?.reviewRequests ?? [])]
    .filter((request) => request.status === "queued" || request.status === "running")
    .sort((a, b) => b.createdAt - a.createdAt)[0]
}

/** A request that failed (or whose admission stayed uncertain) after the latest review. */
export function failedRequest(
  snapshot: CheckoutSnapshot | undefined,
  dismissed: ReadonlySet<string>,
  now = Date.now(),
): ReviewRequest | undefined {
  const latest = [...(snapshot?.reviewRequests ?? [])].sort((a, b) => b.createdAt - a.createdAt)[0]
  if (!latest || dismissed.has(latest.id) || !["failed", "uncertain"].includes(latest.status)) return undefined
  const review = latestReview(snapshot, now)
  return review && review.createdAt > latest.createdAt ? undefined : latest
}

export interface Failure {
  title: string
  message: string
  /** Offer "Choose base…" (the base did not resolve). */
  base: boolean
}

export function failureOf(
  snapshot: CheckoutSnapshot | undefined,
  input: { launchError?: string; workspaceError?: string; dismissed: ReadonlySet<string> },
): Failure | undefined {
  const base = (message: string) => /base|resolve|ambiguous|revision|ref\b/i.test(message)
  if (input.launchError)
    return { title: "Review could not start", message: input.launchError, base: base(input.launchError) }
  if (!snapshot && input.workspaceError)
    return { title: "Workspace unavailable", message: input.workspaceError, base: false }
  const request = failedRequest(snapshot, input.dismissed)
  if (request)
    return {
      title: request.status === "failed" ? "Review could not start" : "Review admission uncertain",
      message: request.message,
      base: base(request.message),
    }
  return undefined
}

export function sidebarMode(input: {
  snapshot?: CheckoutSnapshot
  loading: boolean
  failure?: Failure
  launcherOpen: boolean
  showPrevious: boolean
}): SidebarMode {
  if (!input.snapshot) return input.failure ? "failed" : "loading"
  if (input.failure) return "failed"
  if (input.loading) return "loading"
  if (activeRequest(input.snapshot) && !input.showPrevious) return "running"
  if (input.launcherOpen) return "launcher"
  return openFindings(input.snapshot.findings).length ? "summary" : "empty"
}

/** Something to summarise: a retained review, or findings carried in the checkout. */
export function hasResults(snapshot: CheckoutSnapshot | undefined) {
  return !!latestReview(snapshot) || !!snapshot?.findings.length
}

export function openFindings(findings: readonly ReviewFinding[]) {
  return findings.filter((finding) => finding.state === "open")
}

export function severityCounts(findings: readonly ReviewFinding[], includeClosed = false): Record<Severity, number> {
  const counts: Record<Severity, number> = { High: 0, Medium: 0, Low: 0 }
  for (const finding of includeClosed ? findings : openFindings(findings)) counts[finding.severity] += 1
  return counts
}

/** "14:02" in local time. */
export function clock(at: number) {
  const date = new Date(at)
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`
}

/** "0:42", "12:05", "1:02:09". */
export function elapsed(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = String(total % 60).padStart(2, "0")
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}` : `${minutes}:${seconds}`
}

export const COMPLIANCE: Record<"Pass" | "Warn" | "Fail", { glyph: string; tone: "ok" | "medium" | "high" }> = {
  Pass: { glyph: "✓", tone: "ok" },
  Warn: { glyph: "!", tone: "medium" },
  Fail: { glyph: "✕", tone: "high" },
}

export const LAUNCH_SCOPES = [
  { value: "all-vs-base", label: "All changes", description: "committed + uncommitted vs base" },
  { value: "uncommitted", label: "Uncommitted", description: "working tree and index vs HEAD" },
  { value: "committed-vs-base", label: "Committed", description: "commits since the base" },
  { value: "range", label: "Range…", description: "a commit or a from..to range" },
] as const

export type LaunchScope = (typeof LAUNCH_SCOPES)[number]["value"]

export function launchScopeLabel(scope: ReviewRequest["scope"]) {
  return LAUNCH_SCOPES.find((item) => item.value === scope)?.label.replace("…", "") ?? "In chat"
}
