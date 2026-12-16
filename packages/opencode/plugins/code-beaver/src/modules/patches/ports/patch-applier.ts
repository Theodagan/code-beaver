export interface PatchFilePreview {
  file: string
  /** sha256 of the current file content. */
  before: string
  /** sha256 of the content after exact (no fuzz, no offset) application. */
  after: string
}

/** Exact, text-only unified-diff application inside one checkout. */
export interface PatchApplier {
  preview(directory: string, diff: string): Promise<{ diffHash: string; files: PatchFilePreview[] }>
  /** `check: true` is a dry run (`git apply --check`); otherwise the whole patch applies or none of it. */
  apply(directory: string, diff: string, check: boolean): Promise<void>
  /** sha256 of a checkout-relative text file; rejects symlinks, non-files and oversized files. */
  hash(directory: string, file: string): Promise<string>
}
