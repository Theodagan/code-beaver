import { adviceLine, type TestingAdvice } from "../../../contracts/testing-advice.ts"
import type { CheckoutContext } from "../../findings/api.ts"
import type { ReviewStore } from "../../findings/api.ts"
import type { ReportExporter } from "../ports/report-exporter.ts"
import type { ReviewSnapshot } from "../../../contracts/review"

/** Language for exported reports (settings-backed; headings follow the fixed EN/FR structures). */
export type ReportLanguage = "english" | "french"

export interface ReportExportRequest {
  language?: ReportLanguage
  /** Pin a specific retained review; the most recent retained one otherwise. */
  reviewId?: string
}

export interface ReportExportResult {
  path: string
  language: ReportLanguage
  reviewId: string
}

export interface FindingsExportRequest {
  findingIds: string[]
  language?: ReportLanguage
}

export interface FindingsExportResult {
  path: string
  language: ReportLanguage
  findingIds: string[]
}

export interface ReportExportPorts {
  store: ReviewStore
  reports: ReportExporter
}

const SLUG_LANG: Record<ReportLanguage, string> = { english: "en", french: "fr" }

const stamp = (at: number) => new Date(at).toISOString().slice(0, 10)

/**
 * Slugs the branch-or-scope part of the export filename: a sanitized ref when the
 * publication carries one, the scope mode next, `review` as the skill's fallback.
 */
export function exportSlug(review: { headRef?: string; baseRef?: string; scope?: { mode?: string } }): string {
  const candidate = review.headRef?.trim() || review.baseRef?.trim() || review.scope?.mode || ""
  const slug = candidate
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
  return slug || "review"
}

const REPORT_LANGUAGE_LABEL: Record<ReportLanguage, string> = { english: "English", french: "Français" }
const SEVERITY_LABEL = {
  english: { High: "High", Medium: "Medium", Low: "Low" },
  french: { High: "Élevé", Medium: "Moyen", Low: "Faible" },
} as const

type ExportReview = Parameters<typeof exportSlug>[0] & {
  summary?: { counts?: Record<string, number>; statement?: string; findingIds?: string[] }
  steering?: { status?: "Pass" | "Warn" | "Fail"; note?: string; detected?: boolean }
  changes?: { file: string; purpose: string }[]
  findings?: {
    id: string
    severity: "High" | "Medium" | "Low"
    title: string
    file: string
    line: string | number
    context: string
    problem: string
    violation: string
    proposedFix: string
    risks?: string[]
    state?: string
    resolution?: { kind: "reported" | "checked"; actor: string; at: number }
    lastFixedAt?: number
  }[]
  testingAdvice?: TestingAdvice[]
}

type ExportFinding = NonNullable<ExportReview["findings"]>[number]

const STATE_LABEL = {
  english: { open: "Open", fixed: "Resolved", ignored: "Ignored", deferred: "Deferred" },
  french: { open: "Ouvert", fixed: "Résolu", ignored: "Ignoré", deferred: "Reporté" },
} as const

/** `Resolved · reported by user · 2026-11-01`: the finding's current status, localized. */
function statusLine(finding: ExportFinding, language: ReportLanguage): string {
  const french = language === "french"
  const labels = STATE_LABEL[language] as Record<string, string>
  const state = finding.state ?? "open"
  const parts = [labels[state] ?? state]
  if (state === "fixed" && finding.resolution)
    parts.push(
      french
        ? `${finding.resolution.kind === "checked" ? "vérifié par" : "signalé par"} ${finding.resolution.actor}`
        : `${finding.resolution.kind === "checked" ? "checked by" : "reported by"} ${finding.resolution.actor}`,
    )
  const at = finding.resolution?.at ?? finding.lastFixedAt
  if (state === "fixed" && at) parts.push(stamp(at))
  return `${french ? "Statut" : "Status"}: ${parts.join(" · ")}`
}

/** One finding's evidence block; prose stays verbatim, only labels are localized. */
function renderFinding(finding: ExportFinding, language: ReportLanguage, withStatus: boolean, source?: string) {
  const french = language === "french"
  const severity = (french ? SEVERITY_LABEL.french : SEVERITY_LABEL.english)[finding.severity]
  const blocks = [`### [${severity}] ${finding.title}`, `${finding.id} · \`${finding.file}:${finding.line}\``]
  if (withStatus) blocks.push(statusLine(finding, language))
  if (source) blocks.push(`${french ? "Revue" : "Review"}: ${source}`)
  blocks.push("", "Context", finding.context, "", "Problem", finding.problem)
  if (finding.violation.trim()) blocks.push("", "Violation", finding.violation)
  blocks.push("", french ? "Correctif proposé" : "Advice", finding.proposedFix)
  if (finding.risks?.length)
    blocks.push(
      "",
      french ? "Risques si non corrigé" : "Risks if left unfixed",
      ...finding.risks.map((risk) => `• ${risk}`),
    )
  return blocks.join("\n")
}

/**
 * Builds the skill's EN/FR report structure from the snapshot's stored fields.
 * Prose, paths and evidence stay verbatim; only headings, labels and severity
 * names are localized. Sections without stored content are omitted, never filled.
 */
export function renderExport(review: ExportReview, language: ReportLanguage, date: string): string {
  const french = language === "french"
  const heading = french ? "# Constats de revue de code" : "# Code Review Findings"
  const metadata = french ? "Métadonnées" : "Metadata"
  const summary = french ? "Résumé" : "Summary"
  const steeringHeading = french ? "Conformité aux consignes" : "Steering Compliance"
  const changesHeading = french ? "Aperçu des changements" : "Changes Overview"
  const findingsHeading = french ? "Constats" : "Findings"
  const testingHeading = french ? "Conseils de test" : "Testing Advice"
  const noFindings = french ? "_Aucun constat ouvert._" : "_No open findings._"
  const lines: string[] = [
    heading,
    "",
    `## ${metadata}`,
    french
      ? `- **Date** : ${date}
- **Source** : pipeline code-beaver
- **Branche** : ${review.headRef?.trim() || "inconnue"}
- **Branche de base** : ${review.baseRef?.trim() || "inconnue"}
- **Langue** : ${REPORT_LANGUAGE_LABEL[language]}`
      : `- **Date**: ${date}
- **Source**: code-beaver pipeline
- **Branch**: ${review.headRef?.trim() || "unknown"}
- **Base Branch**: ${review.baseRef?.trim() || "unknown"}
- **Language**: ${REPORT_LANGUAGE_LABEL[language]}`,
  ]
  const counts = review.summary?.counts ?? {}
  const parts = (
    french
      ? ([
          ["Élevé", "High"],
          ["Moyen", "Medium"],
          ["Faible", "Low"],
        ] as const)
      : ([
          ["High", "High"],
          ["Medium", "Medium"],
          ["Low", "Low"],
        ] as const)
  ).map(([label, key]) => `${counts[key] ?? 0} ${label}`)
  lines.push(
    "",
    `## ${summary}`,
    "",
    review.summary?.statement?.trim() || (french ? "Voir les comptes ci-dessous." : "See the counts below."),
    "",
    french ? `Comptes : ${parts.join(" · ")}` : `Counts: ${parts.join(" · ")}`,
  )
  if (review.steering)
    lines.push(
      "",
      `## ${steeringHeading}`,
      "",
      `${review.steering.status}${review.steering.note?.trim() ? `\n\n${review.steering.note.trim()}` : ""}`,
    )
  if (review.changes?.length)
    lines.push(
      "",
      `## ${changesHeading}`,
      "",
      review.changes.map((change) => `- \`${change.file}\` — ${change.purpose}`).join("\n"),
    )
  const open = (review.findings ?? []).filter((finding) => (finding.state ?? "open") === "open")
  const resolved = (review.findings ?? []).filter((finding) => finding.state === "fixed")
  if (open.length)
    lines.push(
      "",
      `## ${findingsHeading}`,
      "",
      open.map((finding) => renderFinding(finding, language, false)).join("\n\n"),
    )
  else lines.push("", `## ${findingsHeading}`, "", noFindings)
  if (resolved.length)
    lines.push(
      "",
      `## ${french ? "Constats résolus" : "Resolved Findings"}`,
      "",
      resolved.map((finding) => renderFinding(finding, language, true)).join("\n\n"),
    )
  if (review.testingAdvice?.length)
    lines.push("", `## ${testingHeading}`, "", review.testingAdvice.map((advice) => `- ${adviceLine(advice)}`).join("\n"))
  return lines.join("\n")
}

/**
 * A multi-selection export: the chosen checkout findings in any state, each with its
 * current status and the review(s) that reported it. Nothing is fabricated: missing
 * branch/base metadata reads "unknown".
 */
export function renderFindingsExport(
  findings: readonly (ExportFinding & { sources?: string[] })[],
  meta: { headRef?: string; baseRef?: string },
  language: ReportLanguage,
  date: string,
): string {
  const french = language === "french"
  const counts = { High: 0, Medium: 0, Low: 0 }
  const states: Record<string, number> = {}
  for (const finding of findings) {
    counts[finding.severity]++
    const state = finding.state ?? "open"
    states[state] = (states[state] ?? 0) + 1
  }
  const severity = french ? SEVERITY_LABEL.french : SEVERITY_LABEL.english
  const labels = STATE_LABEL[language] as Record<string, string>
  return [
    french ? "# Sélection de constats de revue de code" : "# Code Review Findings — Selection",
    "",
    `## ${french ? "Métadonnées" : "Metadata"}`,
    french
      ? `- **Date** : ${date}
- **Source** : pipeline code-beaver (sélection)
- **Branche** : ${meta.headRef?.trim() || "inconnue"}
- **Branche de base** : ${meta.baseRef?.trim() || "inconnue"}
- **Langue** : ${REPORT_LANGUAGE_LABEL[language]}`
      : `- **Date**: ${date}
- **Source**: code-beaver pipeline (selection)
- **Branch**: ${meta.headRef?.trim() || "unknown"}
- **Base Branch**: ${meta.baseRef?.trim() || "unknown"}
- **Language**: ${REPORT_LANGUAGE_LABEL[language]}`,
    "",
    `## ${french ? "Résumé" : "Summary"}`,
    "",
    `${french ? "Comptes" : "Counts"}: ${(["High", "Medium", "Low"] as const).map((key) => `${counts[key]} ${severity[key]}`).join(" · ")}`,
    `${french ? "Statuts" : "Statuses"}: ${Object.entries(states)
      .map(([state, count]) => `${count} ${labels[state] ?? state}`)
      .join(" · ")}`,
    "",
    `## ${french ? "Constats" : "Findings"}`,
    "",
    findings.map((finding) => renderFinding(finding, language, true, finding.sources?.join(", "))).join("\n\n"),
  ].join("\n")
}

/**
 * Exports the retained report evidence under docs/reports/: a stored full
 * report/export document travels verbatim (the skill preserves the finalized
 * report's language); a snapshot without one is built into the skill's EN/FR
 * structure from its stored fields. Nothing outside docs/reports/ is written
 * and nothing is fabricated.
 */
export function createReportExportService(ports: ReportExportPorts, now: () => number = Date.now) {
  return {
    async export(checkout: CheckoutContext, input: ReportExportRequest = {}): Promise<ReportExportResult> {
      const state = await ports.store.get(checkout)
      const retained = state.reviews.filter((review) => review.expiresAt > now())
      const review = input.reviewId
        ? retained.find((candidate) => candidate.id === input.reviewId)
        : [...retained].sort((a, b) => b.createdAt - a.createdAt)[0]
      if (!review) {
        const reviewId = input.reviewId ? ` (${input.reviewId})` : ""
        throw new Error(`No retained review to export${reviewId}`)
      }
      const language: ReportLanguage = input.language ?? state.settings.reportLanguage ?? "english"
      const stored = review.fullReport?.trim()
        ? review.fullReport
        : review.exportDocument?.trim()
          ? review.exportDocument
          : undefined
      // Publication-local evidence carries the report's text; the checkout owns current status.
      const current = new Map(state.findings.map((finding) => [finding.id, finding]))
      const merged = {
        ...review,
        findings: (review.findings ?? []).map((finding) => {
          const live = current.get(finding.id)
          return live
            ? { ...finding, state: live.state, resolution: live.resolution, lastFixedAt: live.lastFixedAt }
            : finding
        }),
      }
      const markdown = stored ?? renderExport(merged, language, stamp(now()))
      const path = await ports.reports.write({
        workspaceRoot: checkout.canonicalDirectory,
        base: `docs/reports/${stamp(now())}-code-beaver-${exportSlug(review)}-${SLUG_LANG[language]}`,
        markdown,
      })
      return { path, language, reviewId: review.id }
    },
    /** Exports an explicit multi-selection of checkout findings (any state) as one document. */
    async exportFindings(checkout: CheckoutContext, input: FindingsExportRequest): Promise<FindingsExportResult> {
      const ids = [...new Set(input.findingIds ?? [])]
      if (!ids.length) throw new Error("Select at least one finding to export")
      const state = await ports.store.get(checkout)
      const byId = new Map(state.findings.map((finding) => [finding.id, finding]))
      const missing = ids.filter((id) => !byId.has(id))
      if (missing.length) throw new Error(`Findings no longer retained: ${missing.join(", ")}`)
      const reviews = [...state.reviews].sort((a, b) => b.createdAt - a.createdAt)
      const selected = ids.map((id) => {
        const finding = byId.get(id)!
        const sources = reviews
          .filter((review) => review.summary.findingIds.includes(id))
          .map((review) => review.name?.trim() || review.id)
        return { ...finding, sources }
      })
      const latest = reviews[0]
      const language: ReportLanguage = input.language ?? state.settings.reportLanguage ?? "english"
      const markdown = renderFindingsExport(
        selected,
        { headRef: latest?.headRef, baseRef: latest?.baseRef ?? state.settings.base },
        language,
        stamp(now()),
      )
      const path = await ports.reports.write({
        workspaceRoot: checkout.canonicalDirectory,
        base: `docs/reports/${stamp(now())}-code-beaver-findings-${ids.length}-${SLUG_LANG[language]}`,
        markdown,
      })
      return { path, language, findingIds: ids }
    },
  }
}
