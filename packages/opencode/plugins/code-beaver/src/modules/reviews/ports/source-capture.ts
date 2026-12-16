import type { CapturedReviewSource, ReviewRequest } from "../../../contracts/review"

export interface SourceCaptureInput {
  directory: string
  scope: Exclude<ReviewRequest["scope"], "conversation">
  base?: string
  range?: string
  paths?: string[]
}

/** Freezes an immutable review source (patch, file inventory, fingerprint) from the checkout. */
export interface SourceCapture {
  capture(input: SourceCaptureInput): Promise<CapturedReviewSource>
  /** The single default remote base, or a thrown, user-facing reason it is unresolved. */
  defaultBase(directory: string): Promise<string>
}
