import type { ImplementerStatus, ReviewFinding, Severity } from "../../contracts/review"

/** Sidebar "Group by" choices (wireframe S); Severity is the default and the report's order. */
export type GroupBy = "severity" | "file" | "type" | "none"

export const GROUP_BY_OPTIONS: readonly { value: GroupBy; name: string; description: string }[] = [
  { value: "severity", name: "Severity", description: "High, Medium, Low (the report's order)" },
  { value: "file", name: "File", description: "One group per file; several files grouped apart" },
  { value: "type", name: "Type", description: "Bug, security, logic, standards" },
  { value: "none", name: "None", description: "One flat list" },
]

export function groupByLabel(by: GroupBy) {
  return GROUP_BY_OPTIONS.find((option) => option.value === by)!.name
}

export interface FindingGroup {
  key: string
  /** Header label; empty for the flat list (no header). */
  label: string
  /** File paths keep their meaningful end visible: they truncate from the left. */
  path: boolean
  findings: ReviewFinding[]
}

export const SEVERITY_ORDER: readonly Severity[] = ["High", "Medium", "Low"]
const TYPE_ORDER: readonly ReviewFinding["type"][] = ["bug", "security", "logic", "standards", "unspecified"]
export const SEVERAL_FILES = "SEVERAL FILES"

/** The files a finding names: a report may list several in one `file` (comma- or semicolon-separated). */
export function findingFiles(file: string): string[] {
  const files = file
    .split(/[,;]/)
    .map((part) => part.trim())
    .filter(Boolean)
  return files.length ? [...new Set(files)] : [file]
}

const bySeverity = (a: ReviewFinding, b: ReviewFinding) =>
  SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity)

/**
 * Groups open findings for the sidebar. A finding is never duplicated: under File, a
 * finding naming several files goes in the single SEVERAL FILES group, so its selection
 * stays unambiguous. Order inside a group is severity first, then the report's order.
 */
export function groupFindings(findings: readonly ReviewFinding[], by: GroupBy): FindingGroup[] {
  const ordered = [...findings].sort(bySeverity)
  if (by === "none") return ordered.length ? [{ key: "all", label: "", path: false, findings: ordered }] : []
  if (by === "severity")
    return SEVERITY_ORDER.map((severity) => ({
      key: severity,
      label: severity.toUpperCase(),
      path: false,
      findings: ordered.filter((finding) => finding.severity === severity),
    })).filter((group) => group.findings.length)
  if (by === "type")
    return TYPE_ORDER.map((type) => ({
      key: type,
      label: type.toUpperCase(),
      path: false,
      findings: ordered.filter((finding) => (finding.type ?? "unspecified") === type),
    })).filter((group) => group.findings.length)
  const groups = new Map<string, FindingGroup>()
  const several: ReviewFinding[] = []
  for (const finding of ordered) {
    const files = findingFiles(finding.file)
    if (files.length > 1) {
      several.push(finding)
      continue
    }
    const group = groups.get(files[0]) ?? { key: `file:${files[0]}`, label: files[0], path: true, findings: [] }
    group.findings.push(finding)
    groups.set(files[0], group)
  }
  const result = [...groups.values()]
  if (several.length) result.push({ key: "several", label: SEVERAL_FILES, path: false, findings: several })
  return result
}

/** The sidebar's visual order, which the panel's Prev/Next follows. */
export function flatten(groups: readonly FindingGroup[]) {
  return groups.flatMap((group) => group.findings)
}

const cells = (value: string) => [...value]

/**
 * Truncates from the left so the end stays visible: whole path segments first
 * (`…/storage/checkout-store.ts`), then characters (`…kout-store.ts`).
 */
export function leftTruncate(label: string, max: number): string {
  if (cells(label).length <= max) return label
  if (max <= 1) return "…"
  const parts = label.split("/")
  for (let index = 1; index < parts.length; index++) {
    const tail = `…/${parts.slice(index).join("/")}`
    if (cells(tail).length <= max) return tail
  }
  return `…${cells(label)
    .slice(-(max - 1))
    .join("")}`
}

/** Right truncation with an ellipsis, by code point. */
export function rightTruncate(label: string, max: number): string {
  const all = cells(label)
  if (all.length <= max) return label
  if (max <= 1) return "…"
  return `${all.slice(0, max - 1).join("")}…`
}

export interface DispatchView {
  /** Latest task status per finding (`dispatch.status` runs). */
  runs: Readonly<Record<string, ImplementerStatus>>
  /** Findings named by a sent dispatch record. */
  sent: ReadonlySet<string>
}

export type StatusTone = "focus" | "ok" | "high" | "dim"

export function isSteered(finding: Pick<ReviewFinding, "fixChoice" | "directive">) {
  return finding.fixChoice === "steering" && !!finding.directive?.text.trim()
}

/**
 * The row's one right-aligned status cell: implementer progress first (✓ fixed, ✕ failed,
 * ◐ running), then ◐ sent, then ✎ steered; under File grouping a multi-file finding shows
 * its extra file count (+2) when it has no other status.
 */
export function statusCell(
  finding: ReviewFinding,
  by: GroupBy,
  dispatch: DispatchView,
): { text: string; tone: StatusTone } | undefined {
  const run = dispatch.runs[finding.id]
  if (finding.state === "fixed") return { text: "✓", tone: "ok" }
  if (run === "completed") return { text: "done", tone: "dim" }
  if (run === "failed" || run === "blocked" || run === "cancelled") return { text: "✕", tone: "high" }
  if (run === "queued" || run === "running" || dispatch.sent.has(finding.id)) return { text: "◐", tone: "focus" }
  if (isSteered(finding)) return { text: "✎", tone: "focus" }
  const files = findingFiles(finding.file)
  if (by === "file" && files.length > 1) return { text: `+${files.length - 1}`, tone: "dim" }
  return undefined
}

/** Proportional bar widths (largest remainder); every non-zero count keeps at least one cell. */
export function barWidths(counts: Record<Severity, number>, width: number): Record<Severity, number> {
  const total = SEVERITY_ORDER.reduce((sum, severity) => sum + counts[severity], 0)
  const result: Record<Severity, number> = { High: 0, Medium: 0, Low: 0 }
  if (!total || width <= 0) return result
  const present = SEVERITY_ORDER.filter((severity) => counts[severity] > 0)
  if (width < present.length) {
    present.slice(0, width).forEach((severity) => (result[severity] = 1))
    return result
  }
  const exact = SEVERITY_ORDER.map((severity) => (counts[severity] / total) * width)
  SEVERITY_ORDER.forEach((severity, index) => (result[severity] = Math.floor(exact[index])))
  let left = width - SEVERITY_ORDER.reduce((sum, severity) => sum + result[severity], 0)
  const byRemainder = SEVERITY_ORDER.map((severity, index) => ({ severity, rest: exact[index] - result[severity] }))
    .filter(({ severity }) => counts[severity] > 0)
    .sort((a, b) => b.rest - a.rest)
  for (let index = 0; left > 0; index = (index + 1) % byRemainder.length, left--)
    result[byRemainder[index].severity] += 1
  for (const severity of present) {
    if (result[severity] > 0) continue
    const donor = [...present].sort((a, b) => result[b] - result[a])[0]
    result[donor] -= 1
    result[severity] = 1
  }
  return result
}
