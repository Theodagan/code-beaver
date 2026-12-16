import type { DispatchTarget, FileChangeStats, ReviewFinding, ReviewRequest, Severity } from "../../contracts/review"
import type { DispatchView, GroupBy } from "../state/grouping"
import type { Failure, LaunchScope, SidebarMode, StoredReview, PresentationState } from "../state/sidebar-model"

export type MoreChoice = "workspace" | "export" | "exports" | "restore" | "settings"

/** The launcher card's form (S4) and its actions. */
export interface LauncherController {
  name?(): string
  setName?(text: string): void
  scope(): LaunchScope
  setScope(scope: LaunchScope): void
  range(): { from: string; to: string }
  setRange(which: "from" | "to", value: string): void
  /** `origin/main · a4c91f2`, or the reason there is none. */
  baseLabel(): string
  reviewerName(): string
  focus(): string
  setFocus(text: string): void
  preview(): { loading: boolean; files: FileChangeStats[]; error?: string; paths?: string[] }
  changeBase(): void
  changeRangeRef(which: "from" | "to"): void
  changeReviewer(): void
  showFiles(): void
  start(): void
}

/** Everything the sidebar reads and does; built by the app, faked in tests. */
export interface SidebarController {
  /** Includes retained resolutions from dissolved reviews in this branch. */
  resolvedCount?(): number
  openResolvedFindings?(): void
  /** The "Resolved & export" modal on its Reviews tab. */
  openExports?(): void
  openAllFindings?(): void
  reviews?(): StoredReview[]
  globalFindings?(): ReviewFinding[]
  openReview?(id: string): void
  exportReview?(id: string): void
  chooseCapturedDiff?(): void
  /** Resolves every open finding in this review, then dissolves it. */
  resolveAndDissolveReview?(reviewId: string): void
  chooseReview?(): void
  viewLabel?(): string
  presentationState?(): PresentationState
  mode(): SidebarMode
  /** Current open findings; listed only in the embedded workspace. */
  findings(): ReviewFinding[]
  selected(): ReadonlySet<string>
  currentId(): string | undefined
  groupBy(): GroupBy
  setGroupBy(by: GroupBy): void
  dispatchView(): DispatchView
  review(): StoredReview | undefined
  counts(): Record<Severity, number>
  totalCounts(): Record<Severity, number>
  reviewerName(): string
  branch(): string | undefined
  /** `origin/main` (the review's base, else the configured one). */
  base(): string | undefined
  target(): DispatchTarget
  setTarget(target: DispatchTarget): void
  /** The two modes' labels, naming the resolved agent each mode runs as. */
  targetNames(): Record<DispatchTarget, string>
  display(): { mascot: boolean; motion: boolean }
  busy(): boolean
  failure(): Failure | undefined
  activeRequest(): ReviewRequest | undefined
  /** "Sent 2 to Plan" for ~2 s after Dispatch. */
  confirmation(): string | undefined
  ignoredCount(): number
  hasResults(): boolean
  launcherOpen(): boolean
  launcher: LauncherController

  toggle(id: string): void
  selectAll(ids: readonly string[]): void
  clear(): void
  /** Title click: make current, open the panel, jump the chat. */
  openFinding(id: string): void
  showLauncher(): void
  closeLauncher(): void
  showPrevious(): void
  openReport(): void
  /** The full-size review workspace: this sidebar plus the finding or report, side by side. */
  /** The side panel (the default presentation). */
  openPanel(): void
  openWorkspace(): void
  openDispatchSheet(): void
  dispatchNow(): void
  stopReview(): void
  chooseBase(): void
  retry(): void
  more(choice: MoreChoice): void
}
