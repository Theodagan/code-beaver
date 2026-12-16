// The model-callable `dispatch` tool's rules: which workers may be dispatched, which model a
// dispatch runs on, and how a call waits or returns. No record is kept: the host owns the child
// session (its title, transcript, outcome and interrupt), so there is nothing to recover.
import { parseModel } from "../../../../../../shared/dispatch/index.mjs"
import type { DispatchModel } from "../../../../contracts/review"
import type { AgentDirectory, AgentEntry } from "../../../reviews/api.ts"
import type { ModelCatalog } from "../../ports/model-catalog.ts"
import type { TaskRunner } from "../../ports/task-runner.ts"

/** Returned text is capped so a waiting caller's context stays small; the child keeps the rest. */
export const TOOL_DISPATCH_MAX_TEXT = 8000

export type ToolDispatchErrorCode =
  | "unknown_worker"
  | "hidden_worker"
  | "self_dispatch"
  | "primary_worker"
  | "invalid_model"
  | "model_not_allowed"
  | "model_conflict"
  | "launch_failed"

/** A refusal the calling agent can read and act on; nothing was started. */
export class ToolDispatchError extends Error {
  constructor(
    readonly code: ToolDispatchErrorCode,
    message: string,
  ) {
    super(`${code}: ${message}`)
    this.name = "ToolDispatchError"
  }
}

export interface ToolDispatchPorts {
  agents: AgentDirectory
  runner: TaskRunner
  /** The model the parent session runs on, when neither the call nor the worker names one. */
  sessionModel?: (sessionID: string) => Promise<DispatchModel | undefined>
  /** Absent: any parseable model is accepted (the host fails an unusable one at launch). */
  catalog?: ModelCatalog
}

export interface ToolDispatchInput {
  sessionID: string
  /** The calling agent; never dispatched to itself. */
  caller: string
  worker: string
  prompt: string
  description: string
  /** `provider/model` or `provider/model#variant`. */
  model?: string
  resources?: readonly string[]
  wait?: boolean
  /** Provider IDs the checkout's settings restrict dispatch to; empty or absent means all. */
  allowedProviders?: readonly string[]
  /** Asserts the caller's own `subagent` permission for the worker; throws when denied. */
  permit?: (worker: string) => Promise<void>
  /** Aborts a waiting call and interrupts its child. */
  signal?: AbortSignal
  /** Live title of the tool call while it waits. */
  progress?: (title: string) => Promise<void>
}

export type ToolDispatchResult =
  | { status: "started"; childID?: string; worker: string; model?: string }
  | {
      status: "done" | "failed" | "cancelled"
      childID?: string
      worker: string
      model?: string
      text: string
      truncated: boolean
      error?: string
    }

const label = (model: DispatchModel) =>
  `${model.providerID}/${model.modelID}${model.variant ? `#${model.variant}` : ""}`

const pinned = (entry: AgentEntry): DispatchModel | undefined =>
  entry.model
    ? {
        providerID: entry.model.providerID,
        modelID: entry.model.id,
        ...(entry.model.variant ? { variant: entry.model.variant } : {}),
      }
    : undefined

const same = (left: DispatchModel, right: DispatchModel) =>
  left.providerID === right.providerID &&
  left.modelID === right.modelID &&
  (left.variant ?? "") === (right.variant ?? "")

/** The worker must exist, be visible, be a subagent, and not be the caller. */
export async function resolveToolWorker(
  ports: Pick<ToolDispatchPorts, "agents">,
  input: Pick<ToolDispatchInput, "worker" | "caller">,
): Promise<AgentEntry> {
  const entry = (await ports.agents.list()).find((agent) => agent.id === input.worker)
  if (!entry) throw new ToolDispatchError("unknown_worker", `no agent named "${input.worker}"`)
  if (entry.hidden) throw new ToolDispatchError("hidden_worker", `"${input.worker}" is hidden and cannot be dispatched`)
  if (entry.id === input.caller) throw new ToolDispatchError("self_dispatch", "an agent cannot dispatch to itself")
  if (entry.mode === "primary")
    throw new ToolDispatchError("primary_worker", `"${input.worker}" is a primary agent; dispatch a subagent`)
  return entry
}

/**
 * The one place a dispatch's model is decided.
 * - A requested model must parse, exist in the catalog, and sit inside the allowed providers.
 * - A worker that pins its own model never runs on another one: a different request is refused
 *   (the host's precedence between `session.create({ model })` and a frontmatter pin is unverified).
 * - No request: the worker's pin, else the parent session's model, else the host default.
 */
export async function resolveToolModel(
  ports: Pick<ToolDispatchPorts, "catalog" | "sessionModel">,
  input: { sessionID: string; worker: AgentEntry; model?: string; allowedProviders?: readonly string[] },
): Promise<DispatchModel | undefined> {
  const pin = pinned(input.worker)
  if (input.model === undefined || input.model.trim() === "") {
    if (pin) return pin
    return (await ports.sessionModel?.(input.sessionID).catch(() => undefined)) ?? undefined
  }
  let parsed: { providerID: string; id: string; variant?: string }
  try {
    parsed = parseModel(input.model.trim())
  } catch {
    throw new ToolDispatchError("invalid_model", `"${input.model}" is not provider/model[#variant]`)
  }
  const requested: DispatchModel = {
    providerID: parsed.providerID,
    modelID: parsed.id,
    ...(parsed.variant ? { variant: parsed.variant } : {}),
  }
  if (pin && !same(pin, requested))
    throw new ToolDispatchError(
      "model_conflict",
      `"${input.worker.id}" pins ${label(pin)}; omit model or ask for that one, not ${label(requested)}`,
    )
  if (ports.catalog) {
    const restricted = input.allowedProviders?.length ? input.allowedProviders : undefined
    const models = await ports.catalog.list(restricted)
    const known = models.some(
      (entry) => entry.providerID === requested.providerID && entry.modelID === requested.modelID,
    )
    if (!known) {
      const allowed = models
        .slice(0, 40)
        .map((entry) => `${entry.providerID}/${entry.modelID}`)
        .join(", ")
      throw new ToolDispatchError(
        "model_not_allowed",
        `${label(requested)} is not an allowed dispatch model${allowed ? `; allowed: ${allowed}` : ""}`,
      )
    }
  }
  return requested
}

/** Starts one worker child session; returns at once, or waits for its final text. */
export async function startToolDispatch(
  ports: ToolDispatchPorts,
  input: ToolDispatchInput,
): Promise<ToolDispatchResult> {
  const worker = await resolveToolWorker(ports, input)
  const model = await resolveToolModel(ports, {
    sessionID: input.sessionID,
    worker,
    ...(input.model !== undefined ? { model: input.model } : {}),
    ...(input.allowedProviders ? { allowedProviders: input.allowedProviders } : {}),
  })
  // Plugin-created children bypass the native subagent tool, so the caller's own subagent rules
  // (for example a global deny) are re-asserted here, before anything starts.
  await input.permit?.(worker.id)
  input.signal?.throwIfAborted()
  const handle = ports.runner.start({
    parentSessionID: input.sessionID,
    agent: worker.id,
    ...(model ? { model } : {}),
    title: input.description,
    prompt: input.prompt,
    resources: [...(input.resources ?? [])],
  })
  const modelLabel = model ? label(model) : undefined
  const base = { worker: worker.id, ...(modelLabel ? { model: modelLabel } : {}) }
  if (!input.wait) {
    const childID = await handle.started
    if (!childID) {
      const settled = await handle.done
      throw new ToolDispatchError("launch_failed", settled.error ?? `the worker did not start (${settled.status})`)
    }
    return { status: "started", childID, ...base }
  }
  const abort = () => void handle.cancel()
  input.signal?.addEventListener("abort", abort, { once: true })
  try {
    await input.progress?.(`${worker.id} · queued`).catch(() => undefined)
    const childID = await handle.started
    if (childID) await input.progress?.(`${worker.id} · running`).catch(() => undefined)
    const result = await handle.done
    await input.progress?.(`${worker.id} · ${result.status}`).catch(() => undefined)
    const truncated = result.text.length > TOOL_DISPATCH_MAX_TEXT
    return {
      status: result.status,
      ...(result.childID ? { childID: result.childID } : {}),
      ...base,
      text: truncated
        ? `${result.text.slice(0, TOOL_DISPATCH_MAX_TEXT)}\n[truncated; open child ${result.childID ?? "session"} for the rest]`
        : result.text,
      truncated,
      ...(result.error ? { error: result.error } : {}),
    }
  } finally {
    input.signal?.removeEventListener("abort", abort)
  }
}
