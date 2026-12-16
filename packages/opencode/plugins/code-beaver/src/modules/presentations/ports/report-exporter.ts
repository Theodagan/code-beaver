/** User-owned export documents under docs/reports/ — never overwritten, suffix on collision. */
export interface ReportExportFile {
  /** Absolute workspace root every relative path resolves against. */
  workspaceRoot: string
  /** Relative path without extension, e.g. `docs/reports/2026-11-01-code-beaver-main-en`. */
  base: string
  markdown: string
}

export interface ReportExporter {
  /** Writes the markdown (`.md`), appending `-2`, `-3`… on collisions; returns the final path. */
  write(input: ReportExportFile): Promise<string>
}
