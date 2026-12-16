import type { DispatchTarget, FixChoice, ReviewFinding } from "../../contracts/review"
import type { DirectiveDraft } from "../state/directive-drafts"
import type { StoredReview, PresentationState } from "../state/sidebar-model"

export type PanelView = "finding" | "dispatch" | "report"

/** Everything the panel reads and does; built by the app, faked in tests. */
export interface PanelController {
  reviews?(): StoredReview[]
  selectedReviewId?(): string | undefined
  selectReview?(id?: string): void
  showFindings?(): void
  showSummary?(): void
  viewLabel?(): string
  chooseReview?(): void
  renameReview?(): void
  dissolveReview?(): void
  exportReview?(): void
  chooseCapturedDiff?(): void
  /** Explicit user focus, distinct from the first-open fallback used by an unselected detail. */
  focusedFindingId?(): string | undefined
  presentationState?(): PresentationState
  inspection?(): "report" | "finding" | undefined
  scopeKey?(): string
  openRetainedReport?(): void
  /** Copy the finding excerpt without sending a message. */
  copy?(id: string): void
  /** Legacy chat-card action: add the excerpt as context without sending. */
  discuss?(id: string): void
  check?(id: string): void
  /** Issue #11: sends a review's actionable testing advice (all, or these indexes) to the agent of this conversation. */
  dispatchAdvice?(reviewId: string, indexes?: number[]): void
  /** Retained resolved findings in the selected review view, newest resolution first. */
  resolvedFindings?(): ReviewFinding[]
  /** The "Resolved & export" modal on its Findings tab (resolved findings, multi-select export). */
  resolved?(): void
  /** The "Resolved & export" modal on its Reviews tab. */
  exports?(): void
  legacy?(): void
  detailed?(): void
  history?(id: string): {
    loading?: boolean
    note?: string
    commits?: { hash: string; author: string; date: string; message: string }[]
  }
  loadHistory?(id: string, refresh?: boolean): void
  view(): PanelView
  /** The finding open in the panel (the sidebar's current row). */
  finding(): ReviewFinding | undefined
  /** The sidebar's visual order, which Prev/Next follow. */
  ordered(): ReviewFinding[]
  selected(): ReadonlySet<string>
  busy(): boolean
  error(): string | undefined
  display(): { mascot: boolean; motion: boolean }
  /** Canonical checkout directory, for `file://` links. */
  directory(): string | undefined

  toggle(id: string): void
  select(id: string): void
  prev(): void
  next(): void
  close(): void

  // §5 finding detail
  steeringText(id: string): string
  /** The radio's state: an optimistic steering choice wins while typing. */
  fixChoice(id: string): FixChoice
  draft(id: string): Pick<DirectiveDraft, "status" | "message"> | undefined
  editSteering(id: string, text: string): void
  chooseFix(id: string, choice: FixChoice): void
  resolveDraft(id: string): void
  discardDraft(id: string): void
  document(id: string): void
  ignore(id: string): void
  restore(id: string): void
  /** Explicit user fallback: records a reported resolution without a Code Beaver tool call. */
  markResolved?(id: string): void
  /** Immediate single-finding execution through the configured Fix Now agent. */
  fixNow?(id: string): void
  explain(id: string): void
  canExplain(id: string): boolean
  applyPatch(id: string): void

  // §6 dispatch sheet
  openDispatchSheet(id?: string): void
  /** Batch triage menu: ignore or document the selected open findings. */
  batchTriage?(): void
  dispatchSingle?(): boolean
  dispatchItems(): ReviewFinding[]
  target(): DispatchTarget
  setTarget(target: DispatchTarget): void
  /** The two modes' labels, naming the resolved agent each mode runs as. */
  targetNames(): Record<DispatchTarget, string>
  /** The model a dispatch to the chosen target would run on, e.g. `openai/gpt-6.1-terra · this chat`. */
  targetModel?(): string | undefined
  /** Opens the model picker: the user's explicit choice overrides whatever would otherwise be resolved. */
  chooseModel?(): void
  send(): void
  openFinding(id: string): void

  // report view
  review(): StoredReview | undefined
  reviewerName(): string
}
