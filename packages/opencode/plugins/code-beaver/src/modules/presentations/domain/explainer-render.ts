import type { ExplainSpec, ResolvedFrame, ExplainProvenance } from "../../../contracts/explainer"
import { BRAND_MARK } from "./brand-mark"

export interface ExplainSubject {
  id: string
  title: string
  severity: string
  file: string
  line: number | string
  patch?: string
  createdAt: string
  provenance?: ExplainProvenance
}
const sourceLabel = (subject: ExplainSubject) =>
  subject.provenance
    ? `Current checkout source (not historical review source) · finding version ${subject.provenance.findingVersion} · epoch ${subject.provenance.epoch} · source ${subject.provenance.sourceFingerprint}`
    : "Current checkout source (not historical review source)"
const esc = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
const marked = (f: ResolvedFrame, n: number) => n >= f.line && n <= (f.endLine ?? f.line)
const codeLines = (f: ResolvedFrame) =>
  f.code
    .map(
      (line, i) =>
        `${marked(f, f.start + i) ? "▶" : " "}${String(f.start + i).padStart(String(f.start + f.code.length).length)} │ ${line}`,
    )
    .join("\n")
const fence = (code: string, language = "") => {
  const width = Math.max(2, ...(code.match(/`+/g) ?? []).map((s) => s.length)) + 1
  const ticks = "`".repeat(width)
  return `${ticks}${language.replace(/[^\w+-]/g, "")}\n${code}\n${ticks}`
}
const label = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/[\r\n]/g, " ")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")

/** Layout is bounded even when the supplied graph has cycles. */
function positions(flow: NonNullable<ExplainSpec["flow"]>) {
  const rank = new Map(flow.nodes.map((n) => [n.id, 0]))
  for (let i = 0; i < flow.nodes.length; i++)
    for (const e of flow.edges) {
      const from = rank.get(e.from)!,
        to = rank.get(e.to)!
      if (to <= from && from + 1 < flow.nodes.length) rank.set(e.to, from + 1)
    }
  const columns = new Map<number, number>()
  return new Map(
    flow.nodes.map((n) => {
      const row = rank.get(n.id)!,
        column = columns.get(row) ?? 0
      columns.set(row, column + 1)
      return [n.id, { x: 30 + column * 290, y: 30 + row * 130 }]
    }),
  )
}

function flowSvg(flow: NonNullable<ExplainSpec["flow"]>) {
  const places = positions(flow)
  const width = Math.max(...[...places.values()].map((p) => p.x)) + 290
  const height = Math.max(...[...places.values()].map((p) => p.y)) + 100
  const edges = flow.edges
    .map((e) => {
      const a = places.get(e.from)!,
        b = places.get(e.to)!
      const horizontal = a.y === b.y
      const x1 = a.x + (horizontal ? (b.x > a.x ? 250 : 0) : 125),
        y1 = a.y + (horizontal ? 35 : b.y > a.y ? 70 : 0)
      const x2 = b.x + (horizontal ? (b.x > a.x ? 0 : 250) : 125),
        y2 = b.y + (horizontal ? 35 : b.y > a.y ? 0 : 70)
      return `<path class="edge" d="M${x1},${y1} L${x2},${y2}" marker-end="url(#arrow)"/>${e.label ? `<text x="${(x1 + x2) / 2 + 8}" y="${(y1 + y2) / 2 - 5}">${esc(e.label)}</text>` : ""}`
    })
    .join("")
  const nodes = flow.nodes
    .map((n) => {
      const { x, y } = places.get(n.id)!
      const shape =
        n.kind === "decision"
          ? `<polygon class="node ${n.kind}" points="${x + 125},${y} ${x + 250},${y + 35} ${x + 125},${y + 70} ${x},${y + 35}"/>`
          : `<rect class="node ${n.kind}" x="${x}" y="${y}" width="250" height="70" rx="${n.kind === "start" ? 35 : 8}"/>`
      const words = n.label.match(/.{1,28}(?:\s|$)|.{1,28}/g) ?? [n.label]
      return (
        shape +
        words
          .map(
            (line, i) =>
              `<text text-anchor="middle" x="${x + 125}" y="${y + 28 + i * 16 - (words.length - 1) * 5}">${esc(line.trim())}</text>`,
          )
          .join("")
      )
    })
    .join("")
  return `<svg role="img" aria-label="Flowchart" viewBox="0 0 ${width} ${height}" width="${width}"><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10z"/></marker></defs>${edges}${nodes}</svg>`
}

function sequenceSvg(messages: NonNullable<ExplainSpec["sequence"]>) {
  const actors = [...new Set(messages.flatMap((m) => [m.from, m.to]))]
  const x = (actor: string) => 100 + actors.indexOf(actor) * 250
  const width = actors.length * 250 + 100,
    height = 100 + messages.length * 60
  return `<svg role="img" aria-label="Sequence diagram" width="${width}" viewBox="0 0 ${width} ${height}"><defs><marker id="seq-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10z"/></marker></defs>${actors.map((a) => `<text text-anchor="middle" x="${x(a)}" y="25">${esc(a)}</text><path class="edge" stroke-dasharray="4 4" d="M${x(a)},40 V${height}"/>`).join("")}${messages
    .map((m, i) => {
      const y = 80 + i * 60,
        from = x(m.from),
        to = x(m.to)
      const d = from === to ? `M${from},${y} h45 v20 h-45` : `M${from},${y} H${to}`
      return `<path class="edge" d="${d}" marker-end="url(#seq-arrow)"/><text text-anchor="middle" x="${from === to ? from + 80 : (from + to) / 2}" y="${y - 8}">${esc(m.message)}</text>`
    })
    .join("")}</svg>`
}

export function explainHtml(subject: ExplainSubject, spec: ExplainSpec, frames: ResolvedFrame[]): string {
  const pre = (value: string) => `<pre>${esc(value)}</pre>`
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(subject.id)} · ${esc(subject.title)}</title><style>
html{color-scheme:light dark;font:16px/1.6 sans-serif;background:#f4f1e9;color:#102333}body{max-width:1100px;margin:auto;padding:32px}h1{font-size:30px}h2{margin-top:42px}pre{overflow:auto;padding:16px;background:#fffdf8;border-radius:8px;white-space:pre}p{white-space:pre-wrap}article{border:1px solid #a3aeb6;border-radius:8px;padding:18px;margin:18px 0}.diagram{overflow:auto}svg{max-width:none}svg text{font:13px sans-serif;fill:currentColor}svg marker path{fill:currentColor}.edge{fill:none;stroke:currentColor;stroke-width:1.5}.node{fill:#fffdf8;stroke:#566672;stroke-width:1.5}.failure{fill:#ffe0dc;stroke:#a13b2e}.fix{fill:#d9efdf;stroke:#276c40}.external{stroke-dasharray:5 3}.metadata{color:#566672}.brand{display:flex;align-items:center;gap:10px;color:#a8480f;font-weight:600}.brand img{height:36px;border-radius:8px}.code-line{display:block}.marked{background:#ffd2a6;color:#102333}@media(prefers-color-scheme:dark){html{background:#102333;color:#f4f1e9}pre{background:#0c1c2a}.metadata{color:#a3aeb6}.brand{color:#f0935a}.node{fill:#183044;stroke:#a3aeb6}.failure{fill:#5e2824;stroke:#f6a397}.fix{fill:#204b30;stroke:#9ed6ae}}
</style><main><div class="brand"><img src="${BRAND_MARK}" alt="">Code Beaver explainer</div><h1>${esc(subject.id)} · ${esc(subject.title)}</h1><p class="metadata">${esc(subject.severity)} · ${esc(subject.file)}:${esc(String(subject.line))} · ${esc(subject.createdAt)}</p><p class="metadata">${esc(sourceLabel(subject))}</p><h2>The problem in plain words</h2><p>${esc(spec.summary)}</p><h2>Where it happens</h2>${frames.map((f, i) => `<article><h3>${i + 1}. ${esc(f.title)}</h3><p class="metadata">${esc(f.file)}:${f.line} · ${f.role}</p>${f.note ? `<p>${esc(f.note)}</p>` : ""}<pre>${f.code.map((line, j) => `<span class="code-line${marked(f, f.start + j) ? " marked" : ""}">${esc(String(f.start + j).padStart(4) + " │ " + line)}</span>`).join("")}</pre></article>`).join("")}${spec.flow ? `<h2>How it flows</h2><div class="diagram">${flowSvg(spec.flow)}</div>` : ""}${spec.sequence ? `<h2>Who talks to whom</h2><div class="diagram">${sequenceSvg(spec.sequence)}</div>` : ""}${spec.fix ? `<h2>The fix</h2><p>${esc(spec.fix.summary)}</p>${spec.fix.code ? pre(spec.fix.code) : ""}` : ""}${subject.patch ? `<h2>Captured proposed patch</h2>${pre(subject.patch)}` : ""}${spec.reproduce?.length ? `<h2>Reproduce it</h2><ol>${spec.reproduce.map((step) => `<li>${esc(step)}</li>`).join("")}</ol>` : ""}</main></html>`
}

export function explainMarkdown(subject: ExplainSubject, spec: ExplainSpec, frames: ResolvedFrame[]): string {
  const sections = [
    `# ${subject.id} · ${subject.title}`,
    `**${subject.severity}** · ${subject.file}:${subject.line} · generated ${subject.createdAt}`,
    sourceLabel(subject),
    "## The problem in plain words",
    spec.summary,
    "## Where it happens",
  ]
  frames.forEach((f, i) =>
    sections.push(
      `### ${i + 1}. ${f.title} — ${f.file}:${f.line} (${f.role})`,
      f.note ?? "",
      fence(codeLines(f), f.language),
    ),
  )
  if (spec.flow) {
    const flow = [
      "flowchart TD",
      ...spec.flow.nodes.map(
        (n) => `  ${n.id}${n.kind === "decision" ? `{\"${label(n.label)}\"}` : `[\"${label(n.label)}\"]`}`,
      ),
      ...spec.flow.edges.map((e) => `  ${e.from} -->${e.label ? `|\"${label(e.label)}\"|` : ""} ${e.to}`),
      "  classDef failure fill:#fee2e2,stroke:#c2410c",
      "  classDef fix fill:#dcfce7,stroke:#15803d",
    ]
    for (const kind of ["failure", "fix"]) {
      const ids = spec.flow.nodes.filter((n) => n.kind === kind).map((n) => n.id)
      if (ids.length) flow.push(`  class ${ids.join(",")} ${kind}`)
    }
    sections.push("## How it flows", fence(flow.join("\n"), "mermaid"))
  }
  if (spec.sequence) {
    const actors = [...new Set(spec.sequence.flatMap((m) => [m.from, m.to]))]
    const name = (actor: string) => `p${actors.indexOf(actor)}`
    sections.push(
      "## Who talks to whom",
      fence(
        [
          "sequenceDiagram",
          ...actors.map((a) => `  participant ${name(a)} as ${label(a).replace(/;/g, ",")}`),
          ...spec.sequence.map((m) => `  ${name(m.from)}->>${name(m.to)}: ${label(m.message).replace(/;/g, ",")}`),
        ].join("\n"),
        "mermaid",
      ),
    )
  }
  if (spec.fix)
    sections.push("## The fix", spec.fix.summary, spec.fix.code ? fence(spec.fix.code, spec.fix.language) : "")
  if (subject.patch) sections.push("## Captured proposed patch", fence(subject.patch, "diff"))
  if (spec.reproduce?.length)
    sections.push("## Reproduce it", spec.reproduce.map((s, i) => `${i + 1}. ${s}`).join("\n"))
  return sections.filter(Boolean).join("\n\n") + "\n"
}

export function explainBoard(subject: ExplainSubject, spec: ExplainSpec, frames: ResolvedFrame[]) {
  const elements: Record<string, unknown>[] = []
  let seed = 0
  const base = (id: string, type: string, x: number, y: number, width: number, height: number) => ({
    id,
    type,
    x,
    y,
    width,
    height,
    angle: 0,
    strokeColor: "#1e1e1e",
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: 1,
    strokeStyle: "solid",
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    roundness: null,
    seed: ++seed,
    version: 1,
    versionNonce: seed,
    isDeleted: false,
    boundElements: [],
    updated: 1,
    link: null,
    locked: false,
  })
  const addText = (id: string, value: string, x: number, y: number, width = 680, fontSize = 16, code = false) => {
    const wrapped = value
      .split("\n")
      .flatMap((line) => line.match(/.{1,85}(?:\s|$)|.{1,85}/g) ?? [""])
      .join("\n")
    const height = wrapped.split("\n").length * fontSize * 1.25
    elements.push({
      ...base(id, "text", x, y, width, height),
      text: wrapped,
      originalText: wrapped,
      fontSize,
      fontFamily: code ? 3 : 1,
      textAlign: "left",
      verticalAlign: "top",
      containerId: null,
      lineHeight: 1.25,
      autoResize: true,
      boundElements: null,
    })
    return height + 20
  }
  let top = addText("title", `${subject.id} · ${subject.title}`, 30, 20, 1400, 24)
  top += addText("provenance", sourceLabel(subject), 30, top, 1400, 14)
  top += addText("summary", spec.summary, 30, top)
  let left = top
  if (spec.flow) {
    const places = positions(spec.flow)
    for (const n of spec.flow.nodes) {
      const p = places.get(n.id)!,
        kind = n.kind === "decision" ? "diamond" : "rectangle"
      elements.push({
        ...base(`node-${n.id}`, kind, p.x, p.y + top, 250, 70),
        backgroundColor: n.kind === "failure" ? "#ffe0dc" : n.kind === "fix" ? "#d9efdf" : "#edf0eb",
      })
      addText(`label-${n.id}`, n.label, p.x + 10, p.y + top + 10, 230, 14)
      left = Math.max(left, p.y + top + 110)
    }
    spec.flow.edges.forEach((e, i) => {
      const a = places.get(e.from)!,
        b = places.get(e.to)!,
        dx = b.x - a.x,
        dy = b.y - a.y
      elements.push({
        ...base(`edge-${i}`, "arrow", a.x + 125, a.y + top + 35, Math.abs(dx), Math.abs(dy)),
        points: [
          [0, 0],
          [dx, dy],
        ],
        startBinding: null,
        endBinding: null,
        startArrowhead: null,
        endArrowhead: "arrow",
      })
      if (e.label) addText(`edge-label-${i}`, e.label, (a.x + b.x) / 2 + 125, (a.y + b.y) / 2 + top + 25, 250, 12)
    })
  }
  const right = spec.flow ? Math.max(...[...positions(spec.flow).values()].map((p) => p.x)) + 330 : 30
  let y = top
  frames.forEach((f, i) => {
    y += addText(`frame-${i}-title`, `${i + 1}. ${f.title} — ${f.file}:${f.line} (${f.role})`, right, y)
    y += addText(`frame-${i}-code`, codeLines(f), right, y, 900, 14, true)
    if (f.note) y += addText(`frame-${i}-note`, f.note, right, y)
  })
  y = Math.max(y, left)
  if (spec.sequence)
    y += addText(
      "sequence",
      "Who talks to whom\n" + spec.sequence.map((m) => `${m.from} → ${m.to}: ${m.message}`).join("\n"),
      30,
      y,
    )
  if (spec.fix) y += addText("fix", "The fix\n" + spec.fix.summary + "\n" + (spec.fix.code ?? ""), 30, y)
  if (spec.reproduce?.length)
    addText("reproduce", "Reproduce it\n" + spec.reproduce.map((s, i) => `${i + 1}. ${s}`).join("\n"), 30, y)
  return {
    type: "excalidraw",
    version: 2,
    source: "code-beaver",
    elements,
    appState: { viewBackgroundColor: "#ffffff", gridSize: null },
    files: {},
  }
}
