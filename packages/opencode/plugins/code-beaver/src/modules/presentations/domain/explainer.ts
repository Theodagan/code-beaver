import type { ExplainSpec, ResolvedFrame } from "../../../contracts/explainer"

const object = (value: unknown, name: string): Record<string, any> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`)
  return value
}
const text = (value: unknown, max: number, name: string): string => {
  if (typeof value !== "string" || !value.trim() || [...value].length > max)
    throw new Error(`${name} must be non-empty text of at most ${max} characters`)
  return value
}
const list = (value: unknown, min: number, max: number, name: string): any[] => {
  if (!Array.isArray(value) || value.length < min || value.length > max)
    throw new Error(`${name} must contain ${min} to ${max} items`)
  return value
}
const integer = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 1

/** Same input contract and bounds as cb_core::explain::parse. */
export function parseExplainSpec(value: unknown): ExplainSpec {
  const raw = object(value, "spec")
  for (const key of Object.keys(raw))
    if (!["summary", "frames", "flow", "sequence", "fix", "reproduce"].includes(key))
      throw new Error(`Unknown explainer field: ${key}`)
  const spec: ExplainSpec = {
    summary: text(raw.summary, 4000, "summary"),
    frames: list(raw.frames, 1, 12, "frames").map((value, i) => {
      const f = object(value, `frames[${i}]`)
      if (
        !integer(f.line) ||
        (f.endLine != null && (!integer(f.endLine) || f.endLine < f.line || f.endLine - f.line >= 40))
      )
        throw new Error(`frames[${i}] must identify 1 to 40 valid source lines`)
      if (!["entry", "call", "data", "check", "failure", "fix", "test"].includes(f.role))
        throw new Error(`Invalid frames[${i}].role`)
      if (typeof f.file !== "string") throw new Error(`frames[${i}].file must be a path`)
      return {
        file: f.file,
        line: f.line,
        role: f.role,
        title: text(f.title, 120, "frame.title"),
        ...(f.endLine != null ? { endLine: f.endLine } : {}),
        ...(f.note != null ? { note: text(f.note, 1000, "frame.note") } : {}),
      }
    }),
  }
  if (raw.flow != null) {
    const flow = object(raw.flow, "flow")
    const ids = new Set<string>()
    const nodes = list(flow.nodes, 2, 24, "flow.nodes").map((value) => {
      const n = object(value, "node")
      if (typeof n.id !== "string" || !/^[a-zA-Z0-9_]{1,32}$/.test(n.id) || ids.has(n.id))
        throw new Error("Flow node IDs must be unique, 1-32 letters, digits or _")
      ids.add(n.id)
      const kind = n.kind ?? "step"
      if (!["start", "step", "decision", "failure", "fix", "external"].includes(kind))
        throw new Error("Invalid flow node kind")
      return { id: n.id, label: text(n.label, 80, "node.label"), kind }
    })
    const edges = list(flow.edges ?? [], 0, 40, "flow.edges").map((value) => {
      const e = object(value, "edge")
      if (!ids.has(e.from) || !ids.has(e.to)) throw new Error("Flow edge joins unknown nodes")
      return { from: e.from, to: e.to, ...(e.label != null ? { label: text(e.label, 40, "edge.label") } : {}) }
    })
    spec.flow = { nodes, edges }
  }
  if (raw.sequence != null) {
    spec.sequence = list(raw.sequence, 1, 20, "sequence").map((value) => {
      const m = object(value, "message")
      return {
        from: text(m.from, 40, "message.from"),
        to: text(m.to, 40, "message.to"),
        message: text(m.message, 120, "message.message"),
      }
    })
    if (new Set(spec.sequence.flatMap((m) => [m.from, m.to])).size > 8)
      throw new Error("sequence may involve at most 8 participants")
  }
  if (raw.fix != null) {
    const fix = object(raw.fix, "fix")
    if (fix.language != null && typeof fix.language !== "string") throw new Error("fix.language must be text")
    spec.fix = {
      summary: text(fix.summary, 2000, "fix.summary"),
      ...(fix.code != null ? { code: text(fix.code, 6000, "fix.code") } : {}),
      ...(fix.language != null ? { language: fix.language } : {}),
    }
  }
  if (raw.reproduce != null)
    spec.reproduce = list(raw.reproduce, 0, 10, "reproduce").map((step) => text(step, 400, "reproduce step"))
  return spec
}

export function resolveFrame(frame: ExplainSpec["frames"][number], source: string): ResolvedFrame {
  const lines = source.split(/\r?\n/)
  if (source.endsWith("\n") || !source) lines.pop()
  const last = frame.endLine ?? frame.line
  if (last > lines.length) throw new Error(`${frame.file}:${last} is past the end of the file (${lines.length} lines)`)
  const start = Math.max(1, frame.line - 3)
  const languages: Record<string, string> = {
    rs: "rust",
    ts: "typescript",
    mts: "typescript",
    cts: "typescript",
    tsx: "tsx",
    js: "javascript",
    mjs: "javascript",
    cjs: "javascript",
    jsx: "jsx",
    py: "python",
    rb: "ruby",
    kt: "kotlin",
    h: "c",
    cc: "cpp",
    hpp: "cpp",
    cs: "csharp",
    sh: "shell",
    bash: "shell",
    zsh: "shell",
    yml: "yaml",
    md: "markdown",
  }
  const extension = frame.file.split(".").pop()!.toLowerCase()
  const language =
    languages[extension] ??
    (["go", "java", "swift", "c", "cpp", "php", "json", "yaml", "toml", "html", "css", "sql"].includes(extension)
      ? extension
      : "text")
  return {
    ...frame,
    start,
    code: lines.slice(start - 1, Math.min(lines.length, last + 3)).map((line) => [...line].slice(0, 240).join("")),
    language,
  }
}
