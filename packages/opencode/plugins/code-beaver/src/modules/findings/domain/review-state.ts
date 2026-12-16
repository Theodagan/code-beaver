import type { FindingHistoryEntry, FindingState, ReviewFinding, Severity } from "../../../contracts/review"

const severities: readonly Severity[] = ["High", "Medium", "Low"]
const findingTypes = ["bug", "security", "logic", "standards", "unspecified"] as const

function normalizeIdentityPart(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US")
}

export function validateFinding(
  input: Omit<ReviewFinding, "id" | "state" | "version" | "createdAt" | "history" | "occurrences" | "fixChoice">,
): string[] {
  const errors: string[] = []
  if (!severities.includes(input.severity)) errors.push("Unknown severity")
  if (!findingTypes.includes(input.type)) errors.push("Unknown finding type")
  for (const [field, value] of Object.entries(input)) {
    if (typeof value === "string" && !value.trim()) errors.push(`${field} must not be empty`)
  }
  const validLine =
    typeof input.line === "number"
      ? Number.isFinite(input.line) && input.line >= 1
      : typeof input.line === "string" && input.line.trim().length > 0
  if (!validLine) errors.push("Line must be a positive number or a nonempty string")
  if (input.file.startsWith("/") || /^[a-z]:[\\/]/i.test(input.file) || input.file.split(/[\\/]/).includes("..")) {
    errors.push("Finding paths must be repository-relative")
  }
  return errors
}

export function findingIdentity(
  finding: Pick<ReviewFinding, "file" | "type" | "title" | "problem" | "context">,
): string {
  return [finding.file, finding.type, finding.title, finding.problem, finding.context]
    .map(normalizeIdentityPart)
    .join("\u001f")
}

export interface TransitionInput {
  state: FindingState
  actor: string
  reason?: string
  evidence?: string
  at: number
  verified?: boolean
}

export function transitionFinding(finding: ReviewFinding, input: TransitionInput): boolean {
  if (!input.actor.trim()) throw new Error("A state transition requires an actor")
  if (!Number.isFinite(input.at)) throw new Error("A state transition requires a valid timestamp")
  if (input.state === "fixed" && input.actor !== "user" && !input.verified) {
    throw new Error("Agent-confirmed fixes require verification")
  }
  if (input.state === "fixed" && input.actor !== "user" && !input.evidence?.trim()) {
    throw new Error("A verified fix requires evidence")
  }
  if (finding.state === input.state) return false

  const entry: FindingHistoryEntry = {
    state: input.state,
    actor: input.actor,
    ...(input.reason ? { reason: input.reason } : {}),
    ...(input.evidence ? { evidence: input.evidence } : {}),
    at: input.at,
  }
  finding.state = input.state
  if (input.state === "open") delete finding.resolution
  if (input.state === "fixed") finding.lastFixedAt = input.at
  finding.version += 1
  finding.history.push(entry)
  return true
}

export function recordOccurrence(
  finding: ReviewFinding,
  occurrence: ReviewFinding["occurrences"][number],
): "added" | "duplicate" | "reopened" {
  if (finding.occurrences.some((item) => item.reviewId === occurrence.reviewId)) return "duplicate"

  finding.occurrences.push(occurrence)
  const fixedAt =
    finding.lastFixedAt ?? finding.history.filter((entry) => entry.state === "fixed").at(-1)?.at ?? Infinity
  if (finding.state === "fixed" && occurrence.at > fixedAt) {
    transitionFinding(finding, {
      state: "open",
      actor: "review",
      reason: "Confirmed recurrence in a subsequent review",
      at: occurrence.at,
    })
    return "reopened"
  }
  return "added"
}

export function severityGroups(
  findings: readonly ReviewFinding[],
): Array<{ severity: Severity; findings: ReviewFinding[] }> {
  return severities
    .map((severity) => ({ severity, findings: findings.filter((finding) => finding.severity === severity) }))
    .filter((group) => group.findings.length > 0)
}
