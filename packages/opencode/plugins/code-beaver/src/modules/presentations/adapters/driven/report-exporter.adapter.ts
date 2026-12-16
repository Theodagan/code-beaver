import { mkdir, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { ReportExportFile, ReportExporter } from "../../ports/report-exporter.ts"

/**
 * Plain filesystem writes under the workspace root. Writes are confined to the
 * relative `base` (no traversal, never absolute) and never overwrite: the first
 * free `-2`, `-3`… suffix wins, mirroring the export skill's rule.
 */
export function createReportExporter(): ReportExporter {
  return {
    async write(input) {
      const base = input.base.replace(/\/+$/, "")
      if (!/^[\w./-]+$/.test(base) || base.includes("..")) throw new Error(`Unsafe export path: ${input.base}`)
      const directory = join(input.workspaceRoot, base.slice(0, base.lastIndexOf("/")))
      await mkdir(directory, { recursive: true })
      let effective = base
      for (let suffix = 2; true; suffix++) {
        try {
          await stat(join(input.workspaceRoot, `./${effective}.md`))
          effective = `${base}-${suffix}`
        } catch {
          break
        }
      }
      const path = join(input.workspaceRoot, `./${effective}.md`)
      await writeFile(path, input.markdown, "utf8")
      return path
    },
  }
}
