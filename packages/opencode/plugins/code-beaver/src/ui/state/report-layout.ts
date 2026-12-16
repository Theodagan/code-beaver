// The report view's text layout: the summary's lead sentence, cell-accurate word wrapping for
// the "Show all" clamps, and the Changes overview as a file tree.
import type { ReportChange } from "../../contracts/review"

/** Inline Markdown markers dropped where the text is drawn plain (the bold lead, wrap estimates). */
export function plain(text: string) {
  return text.replace(/\*\*|__|`/g, "")
}

/** The first sentence (drawn bold) and the rest. A missing or overlong first sentence leaves no lead. */
export function leadSentence(text: string): { lead: string; rest: string } {
  const trimmed = text.trim()
  const match = /^([\s\S]+?[.!?])\s+(?=\S)/.exec(trimmed)
  if (!match) return trimmed.length <= 280 ? { lead: trimmed, rest: "" } : { lead: "", rest: trimmed }
  if (match[1].length > 280) return { lead: "", rest: trimmed }
  return { lead: match[1], rest: trimmed.slice(match[0].length) }
}

/** Word-wraps `text` to `width` cells, keeping its line breaks; words longer than a line are split. */
export function wrapWords(text: string, width: number): string[] {
  const max = Math.max(1, width)
  const lines: string[] = []
  for (const paragraph of text.split("\n")) {
    let line = ""
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      let rest = [...word]
      while (rest.length) {
        const room = line ? max - [...line].length - 1 : max
        if (rest.length <= room) {
          line = line ? `${line} ${rest.join("")}` : rest.join("")
          rest = []
        } else if (line) {
          lines.push(line)
          line = ""
        } else {
          lines.push(rest.slice(0, max).join(""))
          rest = rest.slice(max)
        }
      }
    }
    lines.push(line)
  }
  return lines
}

export type FileTag = "deleted" | "new"

interface TreeDir {
  name: string
  dirs: Map<string, TreeDir>
  files: TreeFile[]
  /** The earliest change under it, so directories follow the report's order. */
  order: number
}

interface TreeFile {
  name: string
  change: number
  tag?: FileTag
}

export interface TreeRow {
  /** The guide drawn before the row (`├─ `, `│  └─ ` …). */
  prefix: string
  kind: "dir" | "file" | "purpose" | "same"
  text: string
  tag?: FileTag
  /** For a file row: which change it belongs to. */
  change?: number
}

const TAGS: [RegExp, FileTag][] = [
  [/\s*\((?:deleted|removed)\)\s*$/i, "deleted"],
  [/\s*\((?:new|added)\)\s*$/i, "new"],
]

/** `screens/a.ts; screens/b.ts (deleted)` → paths with their tags. */
export function changeFiles(file: string): { path: string; tag?: FileTag }[] {
  return file
    .split(/[;,]\s*|\s+and\s+/)
    .map((part) => part.replace(/`/g, "").trim())
    .filter(Boolean)
    .map((part) => {
      for (const [pattern, tag] of TAGS) if (pattern.test(part)) return { path: part.replace(pattern, ""), tag }
      return { path: part }
    })
}

function buildTree(changes: readonly ReportChange[]) {
  const root: TreeDir = { name: "", dirs: new Map(), files: [], order: 0 }
  const seen = new Set<string>()
  changes.forEach((change, index) => {
    for (const file of changeFiles(change.file)) {
      const path = file.path.replace(/^\.?\//, "")
      if (!path || seen.has(path)) continue
      seen.add(path)
      const parts = path.split("/").filter(Boolean)
      let dir = root
      for (const part of parts.slice(0, -1)) {
        let next = dir.dirs.get(part)
        if (!next) dir.dirs.set(part, (next = { name: part, dirs: new Map(), files: [], order: index }))
        dir = next
      }
      dir.files.push({ name: parts.at(-1)!, change: index, tag: file.tag })
    }
  })
  return { root, files: seen.size }
}

/** Single-child directory chains read as one row: `src/adapters/opencode/`. */
function compact(dir: TreeDir): TreeDir {
  let current = dir
  while (current.files.length === 0 && current.dirs.size === 1) {
    const only = [...current.dirs.values()][0]
    current = { ...only, name: current.name ? `${current.name}/${only.name}` : only.name }
  }
  return current
}

type Entry = { dir: TreeDir } | { file: TreeFile }

function entries(dir: TreeDir): Entry[] {
  const dirs = [...dir.dirs.values()].map(compact).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
  // Files of one change sit together, so its purpose is written once under the last of them.
  const files = [...dir.files].sort((a, b) => a.change - b.change || a.name.localeCompare(b.name))
  return [...dirs.map((d) => ({ dir: d })), ...files.map((f) => ({ file: f }))]
}

/**
 * The Changes overview as tree rows `width` cells wide. Each change's purpose is wrapped under the
 * last of its files in a directory; a change spread over several directories says so after the first.
 */
export function changeTreeRows(changes: readonly ReportChange[], width: number): { rows: TreeRow[]; files: number } {
  const { root, files } = buildTree(changes)
  const rows: TreeRow[] = []
  const firstFile = new Map<number, string>()
  const walk = (dir: TreeDir, prefix: string, top: boolean) => {
    const list = entries(dir)
    list.forEach((entry, index) => {
      const last = index === list.length - 1
      const guide = top ? "" : `${prefix}${last ? "└─ " : "├─ "}`
      const inner = top ? "" : `${prefix}${last ? "   " : "│  "}`
      if ("dir" in entry) {
        rows.push({ prefix: guide, kind: "dir", text: `${entry.dir.name}/` })
        walk(entry.dir, inner, false)
        return
      }
      const file = entry.file
      rows.push({ prefix: guide, kind: "file", text: file.name, tag: file.tag, change: file.change })
      const next = list[index + 1]
      if (next && "file" in next && next.file.change === file.change) return
      const indent = `${inner}  `
      const seenAt = firstFile.get(file.change)
      if (seenAt !== undefined) {
        rows.push({ prefix: indent, kind: "same", text: `≡ same change as ${seenAt}` })
        return
      }
      firstFile.set(file.change, file.name)
      const purpose = plain(changes[file.change].purpose.trim())
      for (const line of wrapWords(purpose, width - [...indent].length))
        rows.push({ prefix: indent, kind: "purpose", text: line })
    })
  }
  walk(root, "", true)
  return { rows, files }
}

/** Where a collapsed tree stops: after `max` rows, but never inside a purpose. */
export function treeCut(rows: readonly TreeRow[], max: number) {
  if (rows.length <= max) return rows.length
  let cut = max
  while (cut < rows.length && (rows[cut].kind === "purpose" || rows[cut].kind === "same")) cut++
  return cut
}
