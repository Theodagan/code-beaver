import type {
  CheckoutSettings,
  DispatchRecord,
  FileChangeStats,
  GitRef,
  ImplementerStatus,
  ReviewRequest,
} from "../../contracts/review"
import type { CheckoutSnapshot, WorkspaceRpc } from "./workspace-controller"
import type { Context } from "@opencode/plugin/tui/context"
import { codeBeaverV2Rpc } from "../../../contract/code-beaver.mjs"

/** RPC defaults follow the client's launch location, not the inspected session. */
export function sessionRpc(ctx: Pick<Context, "client" | "data">) {
  const remote = ctx.client.rpc(codeBeaverV2Rpc)
  const scopes = new Map<string, { expectedCheckoutId: string; expectedEpoch: number }>()
  const reads = new Map<string, number>()
  const methods = Object.fromEntries(
    Object.keys(codeBeaverV2Rpc.methods).map((name) => [
      name,
      async (input: unknown) => {
        const { sessionID } = record(input)
        if (typeof sessionID !== "string" || !sessionID)
          throw new Error("A session is required for Code Beaver requests")
        const read = name === "state.get" ? (reads.get(sessionID) ?? 0) + 1 : 0
        if (read) reads.set(sessionID, read)
        const session = ctx.data.session.get(sessionID) ?? (await ctx.client.session.get({ sessionID }))
        if (!session.location?.directory) throw new Error("Session checkout is unavailable; refresh the session")
        const result = await remote[name as keyof typeof codeBeaverV2Rpc.methods](
          name !== "state.get" && scopes.has(sessionID) ? { ...scopes.get(sessionID), ...record(input) } : input,
          {
            location: { directory: session.location.directory },
          },
        )
        if (name === "state.get" && read === reads.get(sessionID) && typeof record(result).checkoutId === "string")
          scopes.set(sessionID, {
            expectedCheckoutId: record(result).checkoutId as string,
            expectedEpoch: (record(result).epoch as number | undefined) ?? 0,
          })
        return result
      },
    ]),
  )
  return { ...methods, events: remote.events } as typeof remote
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid Code Beaver server response")
  return value as Record<string, unknown>
}

function checkoutResponse(value: unknown): CheckoutSnapshot {
  const result = record(value)
  if (
    !Number.isInteger(result.revision) ||
    (result.epoch !== undefined &&
      (typeof result.epoch !== "number" || !Number.isSafeInteger(result.epoch) || result.epoch < 0)) ||
    !Array.isArray(result.findings) ||
    !Array.isArray(result.reviews) ||
    !Array.isArray(result.dispatches)
  ) {
    throw new Error("Invalid checkout state response")
  }
  return result as unknown as CheckoutSnapshot
}

function findingResponse(value: unknown): Awaited<ReturnType<WorkspaceRpc["finding.directive"]>> {
  const result = record(value)
  const finding = record(result.finding)
  if (!Number.isInteger(result.revision) || typeof finding.id !== "string" || !Number.isInteger(finding.version)) {
    throw new Error("Invalid finding update response")
  }
  return result as unknown as Awaited<ReturnType<WorkspaceRpc["finding.directive"]>>
}

type RemoteWorkspace = { [K in keyof WorkspaceRpc]: (input: Parameters<WorkspaceRpc[K]>[0]) => Promise<unknown> }

/** JSON-schema RPC results are unknown in the SDK; narrow at one boundary. */
export function workspaceRpc(remote: RemoteWorkspace): WorkspaceRpc {
  return {
    "state.get": async (input) => checkoutResponse(await remote["state.get"](input)),
    "finding.directive": async (input) => findingResponse(await remote["finding.directive"](input)),
    "finding.disposition": async (input) => findingResponse(await remote["finding.disposition"](input)),
    "finding.fixChoice": async (input) => findingResponse(await remote["finding.fixChoice"](input)),
  }
}

export function reviewReceipt(value: unknown): ReviewRequest {
  const receipt = record(value)
  if (
    typeof receipt.id !== "string" ||
    typeof receipt.message !== "string" ||
    !["queued", "running", "uncertain", "completed", "failed", "cancelled"].includes(String(receipt.status))
  ) {
    throw new Error("Invalid review request response")
  }
  return receipt as unknown as ReviewRequest
}

/** One visible host agent as the settings dialog's role pickers read it. */
export interface SettingsAgent {
  id: string
  name: string
  mode: string
  /** Last matching wildcard edit rule: whether the agent may modify files. */
  edits: boolean
}

export type SettingsRole = "plan" | "task" | "fixNow" | "reviewer"

export interface SettingsResponse {
  revision: number
  settings: CheckoutSettings
  resolvedBase?: string
  baseError?: string
  maintenanceError?: { message: string; at: number }
  /** Every visible host agent; the dialog's pickers list these per eligibility. */
  agents: SettingsAgent[]
  /** Server-resolved role ids; unset or stale settings fall back dynamically. */
  roles: Partial<Record<SettingsRole, string>>
  /** Resolved role with just that role's explicit setting cleared. */
  fallbacks?: Partial<Record<SettingsRole, string>>
}

const isAgent = (candidate: unknown): candidate is SettingsAgent =>
  !!candidate &&
  typeof candidate === "object" &&
  typeof (candidate as SettingsAgent).id === "string" &&
  typeof (candidate as SettingsAgent).name === "string" &&
  typeof (candidate as SettingsAgent).mode === "string" &&
  typeof (candidate as SettingsAgent).edits === "boolean"

export function settingsResponse(value: unknown): SettingsResponse {
  const result = record(value)
  const settings = record(result.settings)
  if (
    !Number.isInteger(result.revision) ||
    !Array.isArray(result.agents) ||
    !result.agents.every(isAgent) ||
    !result.roles ||
    typeof result.roles !== "object" ||
    Array.isArray(result.roles) ||
    Object.values(result.roles).some((id) => id !== undefined && typeof id !== "string")
  ) {
    throw new Error("Invalid settings response")
  }
  if (
    result.fallbacks !== undefined &&
    (!result.fallbacks || typeof result.fallbacks !== "object" || Array.isArray(result.fallbacks) ||
      Object.values(result.fallbacks).some((id) => id !== undefined && typeof id !== "string"))
  ) throw new Error("Invalid role fallbacks")
  for (const key of ["reviewerId", "planAgent", "taskAgent", "fixNowAgent"] as const) {
    const id = settings[key]
    if (id !== undefined && typeof id !== "string") throw new Error("Invalid settings response")
  }
  if (settings.display !== undefined) {
    const display = record(settings.display)
    if ([display.mascot, display.motion].some((value) => value !== undefined && typeof value !== "boolean"))
      throw new Error("Invalid display preferences")
  }
  if (settings.reportLanguage !== undefined && !["english", "french"].includes(String(settings.reportLanguage)))
    throw new Error("Invalid report language")
  for (const value of [settings.findingRetentionDays, settings.reviewDissolveDays]) {
    if (
      value !== undefined &&
      (!Number.isSafeInteger(value) || (value as number) < 1 || Date.now() + (value as number) * 86_400_000 > 8.64e15)
    )
      throw new Error("Invalid review duration")
  }
  if (
    settings.dispatchModelProviders !== undefined &&
    (!Array.isArray(settings.dispatchModelProviders) ||
      settings.dispatchModelProviders.some((id) => typeof id !== "string"))
  )
    throw new Error("Invalid dispatch model providers")
  return result as unknown as SettingsResponse
}

export interface DispatchStatusResponse {
  records: DispatchRecord[]
  runs: Record<string, ImplementerStatus>
}

const RUN_STATES = ["queued", "running", "completed", "blocked", "failed", "cancelled"]

/** `dispatch.status`: sent records plus the latest task status per finding. */
export function dispatchStatusResponse(value: unknown): DispatchStatusResponse {
  const result = record(value)
  if (!Array.isArray(result.records)) throw new Error("Invalid dispatch status response")
  const runs: Record<string, ImplementerStatus> = {}
  const raw = result.runs
  if (Array.isArray(raw)) {
    for (const run of raw as { findingId?: unknown; status?: unknown }[])
      if (typeof run?.findingId === "string" && RUN_STATES.includes(String(run.status)))
        runs[run.findingId] = run.status as ImplementerStatus
  } else if (raw && typeof raw === "object") {
    for (const [findingId, run] of Object.entries(raw as Record<string, unknown>)) {
      const status = typeof run === "string" ? run : (run as { status?: unknown } | null)?.status
      if (RUN_STATES.includes(String(status))) runs[findingId] = status as ImplementerStatus
    }
  }
  return { records: result.records as DispatchRecord[], runs }
}

export function gitRefsResponse(value: unknown): GitRef[] {
  const refs = record(value).refs
  if (!Array.isArray(refs)) throw new Error("Invalid git refs response")
  return refs.filter(
    (ref): ref is GitRef =>
      !!ref && typeof ref === "object" && typeof ref.name === "string" && typeof ref.sha === "string",
  )
}

export interface PreviewResponse {
  baseRef?: string
  headRef: string
  sourceFingerprint: string
  changedFiles: string[]
  files: FileChangeStats[]
}

export function previewResponse(value: unknown): PreviewResponse {
  const result = record(value)
  if (typeof result.sourceFingerprint !== "string" || !Array.isArray(result.changedFiles))
    throw new Error("Invalid review preview response")
  const files = Array.isArray(result.files)
    ? (result.files as FileChangeStats[])
    : (result.changedFiles as string[]).map((path) => ({ path, added: 0, removed: 0 }))
  return { ...(result as unknown as PreviewResponse), files }
}
