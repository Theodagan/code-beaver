import { createMemo, createSignal } from "solid-js"
import type { ReviewFinding } from "../../contracts/review"

export type ReviewMode = "all-vs-base" | "uncommitted" | "committed-vs-base" | "range" | "conversation"

export function createWorkspaceState(initialFindings: ReviewFinding[] = []) {
  const [findings, setFindings] = createSignal(initialFindings)
  const [selectedIds, setSelectedIds] = createSignal<Set<string>>(new Set())
  const [inspectedId, setInspectedId] = createSignal<string>()
  const [fixDirectives, setFixDirectives] = createSignal<Record<string, string>>({})
  const [reviewMode, setReviewMode] = createSignal<ReviewMode>("all-vs-base")

  const selectedFindings = createMemo(() => {
    const selected = selectedIds()
    return findings().filter((finding) => selected.has(finding.id))
  })
  const inspectedFinding = createMemo(() => findings().find((finding) => finding.id === inspectedId()))

  function toggleFinding(findingId: string) {
    if (!findings().some((finding) => finding.id === findingId && finding.state === "open")) return
    const next = new Set(selectedIds())
    if (next.has(findingId)) next.delete(findingId)
    else next.add(findingId)
    setSelectedIds(next)
  }

  function selectFindings(ids: readonly string[]) {
    const available = new Set(
      findings()
        .filter((finding) => finding.state === "open")
        .map((finding) => finding.id),
    )
    setSelectedIds(new Set(ids.filter((id) => available.has(id))))
  }

  function setDirective(findingId: string, value: string) {
    setFixDirectives((current) => ({ ...current, [findingId]: value }))
  }

  function reconcile(nextFindings: ReviewFinding[], drafts: Record<string, string> = {}) {
    const previous = new Map(findings().map((finding) => [finding.id, finding]))
    nextFindings = nextFindings.map((finding) => {
      const existing = previous.get(finding.id)
      return existing && JSON.stringify(existing) === JSON.stringify(finding) ? existing : finding
    })
    const available = new Set(nextFindings.filter((finding) => finding.state === "open").map((finding) => finding.id))
    setFindings(nextFindings)
    setSelectedIds((current) => new Set([...current].filter((id) => available.has(id))))
    if (inspectedId() && !nextFindings.some((finding) => finding.id === inspectedId())) setInspectedId(undefined)
    setFixDirectives((current) =>
      Object.fromEntries(
        nextFindings
          .filter((finding) => available.has(finding.id))
          .map((finding) => {
            return [finding.id, drafts[finding.id] ?? finding.directive?.text ?? finding.proposedFix]
          }),
      ),
    )
  }

  return {
    findings,
    selectedIds,
    inspectedId,
    inspectedFinding,
    selectedFindings,
    fixDirectives,
    reviewMode,
    setFindings,
    setInspectedId,
    setReviewMode,
    toggleFinding,
    selectFindings,
    setDirective,
    reconcile,
  }
}
