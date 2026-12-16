import type { ReviewFinding } from "../../contracts/review"

/** Stored evidence only: this renderer never investigates, dispatches or starts a turn. */
export function findingExcerpt(finding: ReviewFinding, scope: string, fingerprint?: string) {
  return [
    `${finding.id} · ${finding.severity} — ${finding.title}`,
    `Source: ${scope} · version ${finding.version} · ${fingerprint ?? "inspected evidence; no captured diff"}`,
    `${finding.file}:${finding.line}`,
    "",
    finding.problem,
    "",
    "Context",
    finding.context,
    ...(finding.risks?.length ? ["", "Risks if left unfixed", ...finding.risks.map((risk) => `• ${risk}`)] : []),
    "",
    "Advice",
    finding.proposedFix,
  ].join("\n")
}
