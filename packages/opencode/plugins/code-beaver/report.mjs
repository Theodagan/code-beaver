// Code Beaver review records: validation of complete report inputs and
// deterministic rendering of the chat report artifact (also stored as the export document).
//
// Contract sources:
//   skills/code-beaver-findings/SKILL.md        — finding payload fields and severity/type enums
//                                                 (file, line, severity, type, context, problem,
//                                                 violation, fix_suggestion; no aliases).
//   skills/code-beaver-report/SKILL.md          — chat report template, exact field names
//                                                 (Context/Problem/Violation/Fix Suggestion),
//                                                 severity headings, no-findings guidance.
//   skills/code-beaver-export-findings/SKILL.md — export structure (Metadata/Summary/...), filename,
//                                                 French headings and severity label mapping.
//   docs/reports/2026-07-03-code-beaver-sdd-workflow-en.md — observed export style for per-finding
//                                                 Context citation bullets and fix suggestions.
//
// Determinism rules:
//   - No model calls anywhere in this module; every byte of output derives from the inputs.
//   - Unknown fields are rejected (closed record) so rendering stays total.
//   - Finding fields keep the code-beaver-findings names verbatim, including `fix_suggestion`.

import { adviceItem, adviceLine, validateAdvice } from "./src/contracts/testing-advice.ts"
import { FINDING_ANCHOR_LANGUAGE } from "./contract/code-beaver.mjs"

const SEVERITIES = ["High", "Medium", "Low"]
const FINDING_TYPES = ["bug", "security", "logic", "standards", "unspecified"]
const STEERING_STATUSES = ["Pass", "Fail", "Warn"]
const SCOPE_MODES = ["branch", "commit", "working-tree"]
const REPORT_LANGUAGES = ["en", "fr"]

const SEVERITY_LABEL_FR = { High: "Élevé", Medium: "Moyen", Low: "Faible" }

const EN = {
  reportTitle: "Code Review",
  exportTitle: "Code Review Findings",
  summary: "Summary",
  steering: "Steering Compliance",
  steeringDocs: "Steering Docs",
  filesLoaded: "Files Loaded",
  status: "Status",
  changes: "Changes Overview",
  file: "File",
  purpose: "Purpose",
  findings: "Findings",
  context: "Context",
  problem: "Problem",
  violation: "Violation",
  fixSuggestion: "Fix Suggestion",
  testing: "Testing Advice",
  nextSteps: "Next Steps",
  metadata: "Metadata",
  source: "Source",
  date: "Date",
  branch: "Branch",
  baseBranch: "Base Branch",
  language: "Language",
  clean: "No findings — the branch looks clean.",
  cleanLabel: "Residual risk and test gaps",
  yes: "Yes",
  no: "No",
  none: "none",
}

const FR = {
  reportTitle: "Revue de code",
  exportTitle: "Constats de revue de code",
  summary: "Résumé",
  steering: "Conformité aux consignes",
  steeringDocs: "Consignes détectées",
  filesLoaded: "Fichiers chargés",
  status: "Statut",
  changes: "Aperçu des changements",
  file: "Fichier",
  purpose: "Objet",
  findings: "Constats",
  context: "Contexte",
  problem: "Problème",
  violation: "Violation",
  fixSuggestion: "Suggestion de correctif",
  testing: "Conseils de test",
  nextSteps: "Prochaines étapes",
  metadata: "Métadonnées",
  source: "Source",
  date: "Date",
  branch: "Branche",
  baseBranch: "Branche de base",
  language: "Langue",
  clean: "Aucun constat — la branche semble saine.",
  cleanLabel: "Risques résiduels et tests manquants",
  yes: "Oui",
  no: "Non",
  none: "aucun",
}

function t(language) {
  return language === "fr" ? FR : EN
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0
}

function isStringArray(value) {
  return Array.isArray(value) && value.every(isNonEmptyString)
}

function objectKeys(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? Object.keys(value) : undefined
}

function validateReviewInput(input) {
  const errors = []
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, errors: ["Review input must be an object."] }
  }
  const allowed = new Set(["scope", "language", "summary", "steering", "changes", "findings", "testingAdvice", "nextSteps", "clean", "date", "rootCauses"])
  for (const key of objectKeys(input) ?? []) {
    if (!allowed.has(key)) errors.push(`Unknown review input field: ${key}`)
  }
  if (input.date !== undefined && (!isNonEmptyString(input.date) || !/^\d{4}-\d{2}-\d{2}$/.test(input.date))) {
    errors.push("date must be a YYYY-MM-DD string.")
  }

  if (!input.scope || typeof input.scope !== "object" || Array.isArray(input.scope)) {
    errors.push("scope is required.")
  } else {
    for (const key of objectKeys(input.scope) ?? []) {
      if (!["mode", "range", "label", "branch", "baseBranch", "paths"].includes(key)) errors.push(`Unknown scope field: ${key}`)
    }
    if (!SCOPE_MODES.includes(input.scope.mode)) errors.push(`scope.mode must be one of ${SCOPE_MODES.join(", ")}.`)
    if ((input.scope.mode === "branch" || input.scope.mode === "commit") && !isNonEmptyString(input.scope.range)) {
      errors.push("scope.range is required for branch and commit scopes (the exact comparison Sherlock inspected).")
    }
    const paths = input.scope.paths
    if (paths !== undefined) {
      if (!Array.isArray(paths) || paths.length === 0 || paths.some((entry) => typeof entry !== "string" || !entry.trim() || entry.trim() !== entry || entry.startsWith("-") || entry.split(/[\\/]/).includes(".."))) {
        errors.push("scope.paths must be a non-empty array of repository-relative paths (never options, absolute paths, or traversal).")
      }
    }
  }

  if (!REPORT_LANGUAGES.includes(input.language)) errors.push(`language must be one of ${REPORT_LANGUAGES.join(", ")}.`)
  if (!isNonEmptyString(input.summary)) errors.push("summary is required.")

  const steering = input.steering
  if (!steering || typeof steering !== "object" || Array.isArray(steering)) {
    errors.push("steering is required.")
  } else {
    for (const key of objectKeys(steering) ?? []) {
      if (!["detected", "files", "status", "note"].includes(key)) errors.push(`Unknown steering field: ${key}`)
    }
    if (typeof steering.detected !== "boolean") errors.push("steering.detected must be a boolean.")
    if (!isStringArray(steering.files)) errors.push("steering.files must be an array of non-empty strings (empty list when not detected).")
    if (!STEERING_STATUSES.includes(steering.status)) errors.push(`steering.status must be one of ${STEERING_STATUSES.join(", ")}.`)
    if (steering.note !== undefined && !isNonEmptyString(steering.note)) errors.push("steering.note must be a non-empty string when present.")
    if (!steering.detected && steering.status === "Pass") errors.push("steering.status Pass requires steering.detected true.")
  }

  if (!Array.isArray(input.changes)) {
    errors.push("changes is required (an array).")
  } else {
    for (const change of input.changes) {
      if (!objectKeys(change) || objectKeys(change).some((key) => key !== "file" && key !== "purpose") || objectKeys(change).length !== 2) {
        errors.push("Each change entry must contain exactly file and purpose.")
        continue
      }
      if (!isNonEmptyString(change.file) || !isNonEmptyString(change.purpose)) errors.push("Change file and purpose must be non-empty strings.")
    }
  }

  if (!Array.isArray(input.findings)) {
    errors.push("findings is required (an array, possibly empty for a clean review).")
  } else {
    input.findings.forEach((finding, index) => {
      const where = `finding ${index}`
      const keys = objectKeys(finding)
      const allowedFinding = ["file", "line", "severity", "type", "title", "context", "problem", "violation", "fix_suggestion", "fixLanguage", "risks"]
      if (!keys || keys.length === 0 || keys.some((key) => !allowedFinding.includes(key))) {
        errors.push(`${where}: unknown or missing fields (closed format: ${allowedFinding.join(", ")}).`)
        return
      }
      for (const field of ["file", "title", "context", "problem", "violation", "fix_suggestion"]) {
        if (!isNonEmptyString(finding[field])) errors.push(`${where}: ${field} must be a non-empty string.`)
      }
      const lineOk = (typeof finding.line === "number" && Number.isFinite(finding.line) && finding.line >= 1) || isNonEmptyString(finding.line)
      if (!lineOk) errors.push(`${where}: line must be a positive number or a non-empty string (number, range, or code line).`)
      if (!SEVERITIES.includes(finding.severity)) errors.push(`${where}: severity must be one of ${SEVERITIES.join(", ")}.`)
      if (finding.type !== undefined && !FINDING_TYPES.includes(finding.type)) errors.push(`${where}: type must be one of ${FINDING_TYPES.join(", ")}.`)
      if (finding.fixLanguage !== undefined && !isNonEmptyString(finding.fixLanguage)) errors.push(`${where}: fixLanguage must be a non-empty string when present.`)
      if (finding.risks !== undefined && (!isStringArray(finding.risks) || !finding.risks.length)) errors.push(`${where}: risks must be nonempty consequence bullets.`)
    })
    for (let i = 1; i < input.findings.length; i++) {
      if (SEVERITIES.indexOf(input.findings[i]?.severity) < SEVERITIES.indexOf(input.findings[i - 1]?.severity)) {
        errors.push("findings must be ordered High, Medium, Low so severity headings group correctly.")
      }
    }
  }

  if (input.findings?.length === 0) {
    const clean = input.clean
    if (!clean || typeof clean !== "object" || Array.isArray(clean)) {
      errors.push("clean { statement } is required when findings is empty (residual risks and testing gaps).")
    } else {
      for (const key of objectKeys(clean) ?? []) {
        if (key !== "statement") errors.push(`Unknown clean field: ${key}`)
      }
      if (!isNonEmptyString(clean.statement)) errors.push("clean.statement must be a non-empty string (residual risks and missing test coverage).")
    }
    if (!Array.isArray(input.testingAdvice) || input.testingAdvice.length === 0) {
      errors.push("testingAdvice must list the verification that was actually run for a no-findings review.")
    } else errors.push(...validateAdvice(input.testingAdvice))
  } else if (input.testingAdvice !== undefined) {
    errors.push(...validateAdvice(input.testingAdvice))
  }
  if (input.nextSteps !== undefined && !isStringArray(input.nextSteps)) errors.push("nextSteps must be an array of non-empty strings.")
  if (input.clean !== undefined && input.findings?.length > 0) errors.push("clean is only valid when findings is empty.")

  if (input.rootCauses !== undefined) {
    if (!Array.isArray(input.rootCauses)) errors.push("rootCauses must be an array")
    else {
      const seen = new Set()
      for (const group of input.rootCauses) {
        if (!objectKeys(group) || objectKeys(group).some((key) => !["summary", "findingIndexes"].includes(key)) || !isNonEmptyString(group.summary) || !Array.isArray(group.findingIndexes) || group.findingIndexes.length < 2) {
          errors.push("Each root cause needs a summary and at least two findingIndexes")
          continue
        }
        for (const index of group.findingIndexes) {
          if (!Number.isInteger(index) || index < 0 || index >= (input.findings?.length ?? 0) || seen.has(index)) errors.push("Invalid or duplicate root cause finding reference")
          seen.add(index)
        }
      }
    }
  }
  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, input }
}

function normalizeReview(input) {
  const validation = validateReviewInput(input)
  if (!validation.ok) return validation
  return {
    ok: true,
    record: {
      ...validation.input,
      testingAdvice: validation.input.testingAdvice ?? [],
      nextSteps: validation.input.nextSteps ?? [],
      date: validation.input.date ?? new Date().toISOString().slice(0, 10),
      findings: validation.input.findings.map((finding) => ({ ...finding })),
      scope: { ...validation.input.scope },
      steering: { ...validation.input.steering },
    },
  }
}

function blockquoteLines(text) {
  return text.split("\n").map((line) => `> ${line}`).join("\n")
}

function severityLabel(severity, language) {
  return language === "fr" ? SEVERITY_LABEL_FR[severity] : severity
}

function findingHeading(finding, language) {
  return `${severityLabel(finding.severity, language)} - ${finding.file}: ${finding.title}`
}

function fixBlock(finding) {
  const fix = finding.fix_suggestion
  if (finding.fixLanguage) {
    return `\`\`\`${finding.fixLanguage}\n${fix}\n\`\`\``
  }
  return fix
}

function findingBody(finding, language) {
  const tt = t(language)
  const lines = []
  lines.push(`- **${tt.context}**:`)
  lines.push(`  - \`${finding.file}:${finding.line}\`: \`${finding.context}\``)
  lines.push(`- **${tt.problem}**: ${finding.problem}`)
  lines.push(`- **${tt.violation}**: ${finding.violation}`)
  lines.push(`- **${tt.fixSuggestion}**:`)
  lines.push(indentBlock(fixBlock(finding)))
  if (finding.risks?.length) lines.push(`- **${language === "fr" ? "Risques sans correction" : "Risks if left unfixed"}**:`, ...finding.risks.map((risk) => `  - ${risk}`))
  return lines.join("\n")
}

function indentBlock(text) {
  return text.split("\n").map((line) => `  ${line}`).join("\n")
}

function steeringLines(record, tt) {
  const lines = []
  lines.push(`- **${tt.steeringDocs}**: ${record.steering.detected ? tt.yes : tt.no}`)
  lines.push(`- **${tt.filesLoaded}**: ${record.steering.files.length > 0 ? record.steering.files.join(", ") : tt.none}`)
  if (record.steering.note) lines.push(`- **Note**: ${record.steering.note}`)
  lines.push(`- **${tt.status}**: ${record.steering.status}`)
  return lines
}

// A navigation anchor placed immediately before a finding heading in the published chat
// Markdown: a fenced block in the `code-beaver-finding` language holding the stable ID.
function findingAnchor(id, scope) {
  return `\`\`\`${FINDING_ANCHOR_LANGUAGE}\n${id}${scope ? `\nscope:${scope}` : ""}\n\`\`\``
}

/**
 * The chat report with one `code-beaver-finding` anchor block before each finding heading.
 * `ids[i]` is the stable ID of `record.findings[i]`; every other byte equals `record.report`.
 */
function renderChatReport(record, anchors, scope) {
  const tt = t(record.language)
  const lines = []
  lines.push(`# ${tt.reportTitle}`)
  lines.push("")
  lines.push(`## ${tt.summary}`)
  lines.push("")
  lines.push(blockquoteLines(record.summary))
  lines.push("")
  lines.push(`## ${tt.steering}`)
  lines.push("")
  lines.push(...steeringLines(record, tt))
  lines.push("")
  lines.push(`## ${tt.changes}`)
  lines.push("")
  lines.push(`| ${tt.file} | ${tt.purpose} |`)
  lines.push("|------|---------|")
  for (const change of record.changes) lines.push(`| ${change.file} | ${change.purpose} |`)
  lines.push("")
  lines.push(`## ${tt.findings}`)
  lines.push("")
  if (record.findings.length === 0) {
    lines.push(tt.clean)
    lines.push("")
    lines.push(`${tt.cleanLabel}: ${record.clean.statement}`)
  } else {
    record.findings.forEach((finding, index) => {
      if (anchors?.[index]) lines.push(findingAnchor(anchors[index], scope))
      lines.push(`### ${findingHeading(finding, record.language)}`)
      lines.push("")
      lines.push(findingBody(finding, record.language))
      lines.push("")
    })
  }
  lines.push(`## ${tt.testing}`)
  lines.push("")
  for (const advice of record.testingAdvice) {
    const item = adviceItem(advice, 0)
    lines.push(`- ${item.label}`)
    if (item.command) lines.push(`  - \`${item.command}\``)
    if (item.prompt) lines.push(`  - ${item.prompt.replace(/\n/g, " ")}`)
  }
  if (record.nextSteps?.length > 0) {
    lines.push("")
    lines.push(`## ${tt.nextSteps}`)
    lines.push("")
    record.nextSteps.forEach((step, index) => lines.push(`${index + 1}. ${step}`))
  }
  return lines.join("\n")
}

export function createReviewRecord(input, { revision = 1, now = new Date().toISOString() } = {}) {
  const normalized = normalizeReview(input)
  if (!normalized.ok) return normalized
  return {
    ok: true,
    record: {
      ...normalized.record,
      revision,
      createdAt: now,
      status: "finalized",
      report: renderChatReport(normalized.record),
      exportDocument: renderChatReport(normalized.record),
    },
  }
}

/** The review-level anchor: one chat button that toggles this review's summary in the panel. */
function reviewAnchor(review, scope, language) {
  const oneLine = (value) => String(value).replace(/[\r\n\x00-\x1f\x7f]/g, " ").trim()
  const body = `[Review] ${oneLine(review.name)}\n${oneLine(review.id)}\nToggle summary${scope ? `\nscope:${scope}` : ""}`
  const fence = "`".repeat(Math.max(3, ...[...body.matchAll(/`+/g)].map((match) => match[0].length + 1)))
  return `${fence}${FINDING_ANCHOR_LANGUAGE}\n${body}\n${fence}\n\n`
}

export function renderReviewPresentation(record, ids, presentation = "digest", scope, directory, review) {
  if (!Array.isArray(ids) || ids.length !== record.findings.length || !ids.every(isNonEmptyString))
    throw new Error("One stable finding ID is required per reported finding")
  const header = review?.id && review?.name ? reviewAnchor(review, scope, record.language) : ""
  if (presentation === "detailed") return header + renderChatReport(record, ids, scope)
  return header + renderDigest(record, ids, scope, directory)
}

function renderDigest(record, ids, scope, directory) {
  const lines = [`# ${record.language === "fr" ? "Revue de code" : "Code review"}`, "", record.summary, ""]
  for (const group of record.rootCauses ?? []) lines.push(`${record.language === "fr" ? "Cause commune" : "Shared cause"}: ${group.summary} (${group.findingIndexes.map((i) => ids[i]).join(", ")})`, "")
  if (record.findings.length === 0) {
    lines.push(record.clean?.statement ?? (record.language === "fr" ? "Aucun problème détecté." : "No findings."))
  } else {
    const counts = Object.fromEntries(SEVERITIES.map((severity) => [severity, 0]))
    record.findings.forEach((finding, index) => {
      counts[finding.severity] += 1
      const oneLine = (value) => String(value).replace(/[\r\n\x00-\x1f\x7f]/g, " ")
      const file = finding.file.startsWith("/") || !directory ? finding.file : `${directory.replace(/\/$/, "")}/${finding.file}`
      const body = `[${finding.severity}] ${oneLine(finding.title)}\n${ids[index]} · ${oneLine(file)}:${oneLine(finding.line)}\nDetails · Discuss · Explain${scope ? `\nscope:${scope}` : ""}`
      const fence = "`".repeat(Math.max(3, ...[...body.matchAll(/`+/g)].map((match) => match[0].length + 1)))
      lines.push(`${fence}${FINDING_ANCHOR_LANGUAGE}\n${body}\n${fence}`, "")
    })
    lines.push("", `**${record.language === "fr" ? "Total" : "Totals"}: ${SEVERITIES.filter((severity) => counts[severity]).map((severity) => `${counts[severity]} ${severity}`).join(" · ")}**`)
  }
  if (record.testingAdvice?.length) {
    lines.push("", `**${record.language === "fr" ? "Vérification" : "Verification"}:** ${record.testingAdvice.map(adviceLine).join(" ")}`)
  }
  return lines.join("\n")
}

/** Compatibility/full-report API; exports and explicit detailed requests remain full. */
export function renderAnchoredReport(record, ids) {
  return renderReviewPresentation(record, ids, "detailed")
}
