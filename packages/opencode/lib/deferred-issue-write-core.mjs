import path from "node:path"

const DEFAULT_SOURCE = "Previous review triaged by /triage-findings"
const TRIAGE_DECISION = "Deferred during `/triage-findings`; not included in the immediate fix plan."
const SEVERITIES = new Set(["High", "Medium", "Low", "unspecified"])
const TYPES = new Set(["bug", "security", "logic", "standards", "unspecified"])
const SECTIONS = ["Problem", "Evidence", "Violation", "Suggested Fix", "Triage Decision"]
const MAX_SLUG_LENGTH = 180

export const DEFERRED_ISSUE_TEMPLATE = [
  "# {{title}}",
  "",
  "- **Source**: {{source}}",
  "- **Severity**: {{severity}}",
  "- **Type**: {{type}}",
  "- **File**: `{{file}}`",
  "- **Line**: `{{line}}`",
  "- **Status**: Deferred",
  "",
  "## Problem",
  "",
  "{{problem}}",
  "",
  "## Evidence",
  "",
  "```text",
  "{{context}}",
  "```",
  "",
  "## Violation",
  "",
  "{{violation}}",
  "",
  "## Suggested Fix",
  "",
  "{{fix_suggestion}}",
  "",
  "## Triage Decision",
  "",
  TRIAGE_DECISION,
  "",
].join("\n")

function buildResult(status, fields = {}) {
  return {
    status,
    valid: false,
    errors: [],
    warnings: [],
    normalized: undefined,
    newContent: undefined,
    ...fields,
  }
}

function cleanSingleLine(value, label, { required = true } = {}) {
  if (value === undefined || value === null || String(value).trim() === "") {
    return required ? { error: `${label} is required and must be non-empty.` } : { value: undefined }
  }
  const text = String(value).trim()
  if (/\r|\n/.test(text)) return { error: `${label} must be a single line.` }
  return { value: text }
}

function cleanBody(value) {
  if (value === undefined || value === null || String(value).trim() === "") return "Not provided."
  return String(value).trim()
}

function normalizeDeferredIssue(fields = {}) {
  const errors = []
  const normalized = {}
  for (const [key, label] of [
    ["title", "title"],
    ["file", "file"],
    ["line", "line"],
  ]) {
    const result = cleanSingleLine(fields[key], label)
    if (result.error) errors.push({ message: result.error })
    else normalized[key] = result.value
  }

  if (fields.problem === undefined || fields.problem === null || String(fields.problem).trim() === "") {
    errors.push({ message: "problem is required and must be non-empty." })
  } else {
    normalized.problem = String(fields.problem).trim()
  }

  const source = cleanSingleLine(fields.source ?? DEFAULT_SOURCE, "source")
  if (source.error) errors.push({ message: source.error })
  else normalized.source = source.value

  normalized.severity = fields.severity ?? "unspecified"
  if (!SEVERITIES.has(normalized.severity)) errors.push({ message: `Unsupported severity: ${normalized.severity}.` })
  normalized.type = fields.type ?? "unspecified"
  if (!TYPES.has(normalized.type)) errors.push({ message: `Unsupported type: ${normalized.type}.` })

  if (normalized.file?.includes("`")) errors.push({ message: "file must not contain backticks." })
  if (normalized.line?.includes("`")) errors.push({ message: "line must not contain backticks." })
  normalized.context = cleanBody(fields.context)
  normalized.violation = cleanBody(fields.violation)
  normalized.fixSuggestion = cleanBody(fields.fixSuggestion)

  return buildResult(errors.length === 0 ? "valid" : "invalid", {
    valid: errors.length === 0,
    errors,
    normalized,
  })
}

function evidenceFence(context) {
  const runs = String(context).match(/`+/g) ?? []
  const length = Math.max(3, ...runs.map((run) => run.length + 1))
  return "`".repeat(length)
}

export function renderDeferredIssue(fields = {}) {
  const validation = normalizeDeferredIssue(fields)
  if (!validation.valid) return validation
  const value = validation.normalized
  const fence = evidenceFence(value.context)
  const content = [
    `# ${value.title}`,
    "",
    `- **Source**: ${value.source}`,
    `- **Severity**: ${value.severity}`,
    `- **Type**: ${value.type}`,
    `- **File**: \`${value.file}\``,
    `- **Line**: \`${value.line}\``,
    "- **Status**: Deferred",
    "",
    "## Problem",
    "",
    value.problem,
    "",
    "## Evidence",
    "",
    `${fence}text`,
    value.context,
    fence,
    "",
    "## Violation",
    "",
    value.violation,
    "",
    "## Suggested Fix",
    "",
    value.fixSuggestion,
    "",
    "## Triage Decision",
    "",
    TRIAGE_DECISION,
    "",
  ].join("\n")
  const renderedValidation = validateDeferredIssue(content)
  if (!renderedValidation.valid) return renderedValidation
  return buildResult("ok", { valid: true, normalized: value, newContent: content })
}

export function validateDeferredIssue(content) {
  const text = String(content ?? "")
  const lines = text.split(/\r?\n/)
  const errors = []
  if (!/^#\s+\S/.test(lines[0] ?? "")) errors.push({ line: 1, message: "The document must start with a non-empty H1 title." })

  const metadata = ["Source", "Severity", "Type", "File", "Line", "Status"]
  const metadataValues = {}
  for (const label of metadata) {
    const matches = lines.filter((line) => line.startsWith(`- **${label}**:`))
    if (matches.length !== 1) errors.push({ message: `Expected exactly one ${label} metadata field.` })
    else metadataValues[label] = matches[0].slice(matches[0].indexOf(":") + 1).trim()
  }
  if (!lines.includes("- **Status**: Deferred")) errors.push({ message: "Status must be Deferred." })
  if (!metadataValues.Source) errors.push({ message: "Source must not be empty." })
  if (!SEVERITIES.has(metadataValues.Severity)) errors.push({ message: `Unsupported severity: ${metadataValues.Severity ?? "missing"}.` })
  if (!TYPES.has(metadataValues.Type)) errors.push({ message: `Unsupported type: ${metadataValues.Type ?? "missing"}.` })
  if (!/^`[^`]+`$/.test(metadataValues.File ?? "")) errors.push({ message: "File metadata must contain one non-empty inline code span." })
  if (!/^`[^`]+`$/.test(metadataValues.Line ?? "")) errors.push({ message: "Line metadata must contain one non-empty inline code span." })

  const headings = lines.filter((line) => /^##\s+/.test(line)).map((line) => line.replace(/^##\s+/, "").trim())
  if (headings.length !== SECTIONS.length || headings.some((heading, index) => heading !== SECTIONS[index])) {
    errors.push({ message: `Required sections must appear exactly once in this order: ${SECTIONS.join(", ")}.` })
  }
  if (!lines.includes(TRIAGE_DECISION)) errors.push({ message: "The canonical triage decision is missing or changed." })

  const evidenceIndex = lines.indexOf("## Evidence")
  const violationIndex = lines.indexOf("## Violation")
  if (evidenceIndex >= 0 && violationIndex > evidenceIndex) {
    const evidenceLines = lines.slice(evidenceIndex + 1, violationIndex)
    const opening = evidenceLines.find((line) => /^`{3,}text$/.test(line))
    if (!opening) {
      errors.push({ message: "Evidence must use a fenced text block." })
    } else {
      const fence = opening.slice(0, -4)
      if (!evidenceLines.includes(fence)) errors.push({ message: "The Evidence text fence is not closed." })
    }
  }

  return buildResult(errors.length === 0 ? "valid" : "invalid", { valid: errors.length === 0, errors })
}

export function slugifyDeferredIssue(value) {
  const slug = String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/g, "")
  return slug || "finding"
}

export function buildDeferredIssueFilename({ title, date, suffix = 1 } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date ?? ""))) return undefined
  const parsed = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== date) return undefined
  const suffixPart = suffix > 1 ? `-${suffix}` : ""
  return `${date}-code-beaver-${slugifyDeferredIssue(title)}${suffixPart}.md`
}

export function selectDeferredIssueFilename({ title, date, existingNames = [] } = {}) {
  const existing = new Set(existingNames)
  for (let suffix = 1; suffix <= existing.size + 2; suffix += 1) {
    const filename = buildDeferredIssueFilename({ title, date, suffix })
    if (!filename) return undefined
    if (!existing.has(filename)) return filename
  }
  return undefined
}

export function resolveDeferredIssuePath(worktree, filePath) {
  if (!filePath || path.isAbsolute(filePath)) return { status: "invalid", error: "filePath must be relative to the active worktree." }
  const root = path.resolve(worktree, "docs", "issues")
  const target = path.resolve(worktree, filePath)
  const relative = path.relative(root, target)
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative) || relative.includes(path.sep) || path.extname(target) !== ".md") {
    return { status: "invalid", error: "filePath must match docs/issues/<file>.md within the active worktree." }
  }
  return { status: "resolved", path: target, relativePath: path.relative(worktree, target) }
}
