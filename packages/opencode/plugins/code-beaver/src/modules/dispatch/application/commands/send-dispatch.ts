import { createHash } from "node:crypto"
import type { DispatchModel, DispatchRecord, DispatchTask, ReviewFinding } from "../../../../contracts/review"
import {
  assertNoWriter,
  capturedReviews,
  checkoutOperation,
  type CheckoutContext,
  type ReviewStore,
} from "../../../findings/api.ts"
import type { AgentDirectory } from "../../../reviews/api.ts"
import { buildDispatchPacket, taskPrompt, taskTitle } from "../../domain/dispatch-packet.ts"
import type { TaskRunHandle, TaskRunResult, TaskRunner } from "../../ports/task-runner.ts"

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex")

export interface DispatchPorts {
  store: ReviewStore
  agents: AgentDirectory
  runner: TaskRunner
  /** Tells the UI the dispatch state moved; advisory, never awaited for correctness. */
  changed?: (sessionID: string) => void | Promise<unknown>
  /** The plugin's serial queue: background settlements run through it, one request at a time. */
  enqueue?: Enqueue
  /** `pid:uuid` of this process, stamped on every task it starts. */
  owner?: string
  /** The model a chat session currently runs on; the fallback when neither the user nor the agent pins one. */
  sessionModel?: (sessionID: string) => Promise<DispatchModel | undefined>
}

export type DispatchModelSource = "chosen" | "agent" | "session" | "host-default"

/**
 * The model a dispatch will run on, decided before launch so it can be shown and recorded.
 * Never leave it to the host: a child created without a model gets the host's default, which may
 * be unavailable to the user (a dispatched Plan task once ran on `opencode/pulse-alpha-free` and
 * failed with a region error while the chat ran on another model).
 */
export async function resolveDispatchModel(
  ports: Pick<DispatchPorts, "agents" | "sessionModel">,
  input: { sessionID: string; agent: string; model?: DispatchModel },
): Promise<{ model?: DispatchModel; source: DispatchModelSource }> {
  if (input.model) return { model: input.model, source: "chosen" }
  const entry = (await ports.agents.list()).find((agent) => agent.id === input.agent)
  if (entry?.model)
    return {
      model: {
        providerID: entry.model.providerID,
        modelID: entry.model.id,
        ...(entry.model.variant ? { variant: entry.model.variant } : {}),
      },
      source: "agent",
    }
  const inherited = await ports.sessionModel?.(input.sessionID).catch(() => undefined)
  return inherited ? { model: inherited, source: "session" } : { source: "host-default" }
}

export type Enqueue = <T>(level: "control" | "normal", job: () => Promise<T>) => Promise<T>

const inline: Enqueue = (_level, job) => job()

/** True when the process named by an owner stamp still runs on this machine. */
export function ownerAlive(owner: string): boolean {
  const pid = Number(owner.split(":")[0])
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code === "EPERM"
  }
}

const resultPatch = (result: TaskRunResult, at: number): Partial<DispatchTask> => ({
  state: result.status,
  endedAt: at,
  ...(result.childID ? { sessionId: result.childID } : {}),
  ...(result.text ? { resultExcerpt: result.text.slice(0, 500) } : {}),
  ...(result.error ? { error: result.error } : {}),
})

export interface DispatchSendInput {
  sessionID: string
  actionID: string
  /** Any visible agent, primary or subagent. */
  agent: string
  /** Omitted = the agent's own default model. */
  model?: DispatchModel
  ids: string[]
  expectedVersions: Record<string, number>
  /** Reset epoch the selection was made in; a purge + re-review can reuse IDs and versions. */
  expectedEpoch?: number
  confirmed: true
}

/** Version/open-state/steering guards; returns the selected findings in order. */
export function selectFindings(
  findings: readonly ReviewFinding[],
  input: Pick<DispatchSendInput, "ids" | "expectedVersions">,
) {
  const ids = [...new Set(input.ids)]
  if (!ids.length || ids.length !== input.ids.length) throw new Error("Select a nonempty unique set of findings")
  const selected = ids.map((id) => findings.find((finding) => finding.id === id))
  if (
    selected.some(
      (finding) => !finding || finding.state !== "open" || finding.version !== input.expectedVersions[finding.id],
    )
  )
    throw new Error("Selection contains expired, closed, or changed findings. Refresh and confirm again.")
  return selected as ReviewFinding[]
}

const TERMINAL = new Set(["done", "failed", "cancelled"])

/** Process-wide maps are scoped by checkout so two checkouts never share a task key. */
const taskKey = (checkout: CheckoutContext, recordId: string, findingId: string) =>
  `${checkout.checkoutId}:${recordId}:${findingId}`

/** Live handles of this process, keyed `checkoutId:recordId:findingId`, for Stop. */
export const liveTasks = new Map<string, TaskRunHandle>()

/** Results of tasks that ended but whose settlement job has not run yet; Stop must not overwrite them. */
export const unsettledResults = new Map<string, TaskRunResult>()

/** Moves one task to a new state only if it is still in one of the `from` states. */
async function settleTask(
  ports: Pick<DispatchPorts, "store">,
  checkout: CheckoutContext,
  recordId: string,
  findingId: string,
  from: DispatchTask["state"][],
  patch: Partial<DispatchTask>,
) {
  const outcome = await ports.store.mutate(checkout, undefined, (state) => {
    const task = state.dispatches
      .find((record) => record.id === recordId)
      ?.tasks?.find((item) => item.findingId === findingId)
    if (!task || !from.includes(task.state)) return false
    Object.assign(task, patch)
    return true
  })
  return outcome.result as boolean
}

/**
 * Starts one child session per selected finding, the moment the user confirms: validate, record
 * (idempotent by actionID), then launch. Never queues a prompt in the user's chat, never switches
 * its agent, never resends. The chat only receives the host's native subagent notice per task.
 */
export async function startDispatch(
  ports: DispatchPorts,
  checkout: CheckoutContext,
  input: DispatchSendInput,
  now: () => number,
): Promise<DispatchRecord> {
  const { store, agents, runner } = ports
  if (input.confirmed !== true) throw new Error("Explicit dispatch confirmation is required")
  if (typeof input.agent !== "string" || !input.agent.trim()) throw new Error("Choose an agent to dispatch to")
  const prepared = await checkoutOperation(checkout.checkoutId, async () => {
    const id = `dispatch-${hash([input.sessionID, input.actionID]).slice(0, 32)}`
    const cached = (await store.get(checkout)).dispatches.find((record) => record.id === id)
    if (cached) {
      if (
        cached.agent !== input.agent ||
        (input.model !== undefined && JSON.stringify(cached.model ?? null) !== JSON.stringify(input.model)) ||
        JSON.stringify(cached.ids) !== JSON.stringify(input.ids) ||
        JSON.stringify(cached.versions) !== JSON.stringify(input.expectedVersions)
      )
        throw new Error("Dispatch action ID already belongs to a different hand-off")
      return { record: cached, launches: [] as { task: DispatchTask; prompt: string; title: string; file: string }[] }
    }
    if (!(await agents.list()).some((agent) => agent.id === input.agent && !agent.hidden))
      throw new Error(`The ${input.agent} agent is unavailable`)
    const { model } = await resolveDispatchModel(ports, input)
    const { result } = await store.mutate(checkout, undefined, (state) => {
      const epoch = state.epoch ?? 0
      if (input.expectedEpoch !== undefined && input.expectedEpoch !== epoch)
        throw new Error("Checkout was reset; refresh and confirm the selection again")
      assertNoWriter(state)
      const selected = selectFindings(state.findings, input)
      const reviews = capturedReviews(state.reviews)
      const launches = selected.map((finding) => {
        const packet = buildDispatchPacket({
          target: "agent",
          checkoutId: checkout.checkoutId,
          selected: [finding],
          findings: state.findings,
          reviews,
        })
        const task: DispatchTask = {
          findingId: finding.id,
          version: finding.version,
          state: "pending",
          ...(ports.owner ? { owner: ports.owner } : {}),
        }
        return { task, prompt: taskPrompt(packet), title: taskTitle(finding), file: finding.file }
      })
      const record: DispatchRecord = {
        id,
        actionId: input.actionID,
        sourceSessionId: input.sessionID,
        agent: input.agent,
        ...(model ? { model } : {}),
        epoch,
        tasks: launches.map((launch) => launch.task),
        ids: [...input.ids],
        versions: { ...input.expectedVersions },
        at: now(),
        status: "sent",
      }
      state.dispatches.push(record)
      return { record, launches }
    })
    return result
  })
  // Fire immediately: nothing below waits on a child finishing.
  const notify = () => void Promise.resolve(ports.changed?.(input.sessionID)).catch(() => undefined)
  const recordId = prepared.record.id
  const settle = (findingId: string, from: DispatchTask["state"][], patch: Partial<DispatchTask>) =>
    settleTask(ports, checkout, recordId, findingId, from, patch)
  const enqueue = ports.enqueue ?? inline
  for (const launch of prepared.launches) {
    const findingId = launch.task.findingId
    const key = taskKey(checkout, recordId, findingId)
    let handle: TaskRunHandle
    try {
      handle = runner.start({
        parentSessionID: input.sessionID,
        agent: input.agent,
        ...(prepared.record.model ? { model: prepared.record.model } : {}),
        title: launch.title,
        prompt: launch.prompt,
        resources: [launch.file],
        location: { directory: checkout.canonicalDirectory },
        async authorize() {
          const state = await store.get(checkout)
          const finding = state.findings.find((item) => item.id === findingId)
          if (!finding || finding.state !== "open" || finding.version !== launch.task.version)
            throw new Error(`stale_finding: ${findingId} changed or is no longer open`)
          if ((state.epoch ?? 0) !== (prepared.record.epoch ?? 0))
            throw new Error("checkout_reset: the checkout was reset")
        },
      })
    } catch (cause) {
      await settle(findingId, ["pending"], {
        state: "failed",
        endedAt: now(),
        error: cause instanceof Error ? cause.message : String(cause),
      })
      continue
    }
    liveTasks.set(key, handle)
    // Settlements are queued jobs: they never interleave with a Stop or any other request.
    void handle.started
      .then(async (childID) => {
        if (!childID) return
        const moved = await enqueue("normal", () =>
          settle(findingId, ["pending"], { state: "running", sessionId: childID, startedAt: now() }),
        )
        if (moved) notify()
      })
      .catch(() => undefined)
    // A rejected `done` is a failed task, never a task stuck running; the entry is always released.
    void handle.done
      .catch(
        (cause): TaskRunResult => ({
          status: "failed",
          text: "",
          error: cause instanceof Error ? cause.message : String(cause),
        }),
      )
      .then(async (result) => {
        liveTasks.delete(key)
        unsettledResults.set(key, result)
        try {
          await enqueue("normal", () =>
            settle(findingId, ["pending", "running", "waiting"], resultPatch(result, now())),
          )
        } finally {
          unsettledResults.delete(key)
        }
        notify()
      })
      .catch(() => undefined)
      .finally(() => liveTasks.delete(key))
  }
  notify()
  return (await store.get(checkout)).dispatches.find((record) => record.id === recordId)!
}

/** How long Stop waits for a child to acknowledge the interrupt before recording it as cancelled. */
const CANCEL_GRACE_MS = 5000

/**
 * Stops one task or every unfinished task of a dispatch. Terminal tasks are untouched. It runs as a
 * queue job, so no settlement interleaves; the recorded outcome is whatever the run actually ended
 * with, so a task that finished or failed first is never rewritten as cancelled.
 */
export async function cancelDispatch(
  ports: DispatchPorts,
  checkout: CheckoutContext,
  input: { sessionID: string; dispatchId: string; findingId?: string; confirmed: true },
  now: () => number,
) {
  if (input.confirmed !== true) throw new Error("Explicit confirmation is required to stop a dispatch")
  const state = await ports.store.get(checkout)
  const record = state.dispatches.find((item) => item.id === input.dispatchId)
  if (!record || record.sourceSessionId !== input.sessionID)
    throw new Error("Dispatch belongs to another session or has expired")
  const targets = (record.tasks ?? []).filter(
    (task) => (!input.findingId || task.findingId === input.findingId) && !TERMINAL.has(task.state),
  )
  for (const task of targets) {
    const key = taskKey(checkout, record.id, task.findingId)
    const handle = liveTasks.get(key)
    const finished = unsettledResults.get(key)
    let patch: Partial<DispatchTask> = { state: "cancelled", endedAt: now() }
    // The run already ended and only its settlement is queued: record that real outcome.
    if (finished) patch = resultPatch(finished, now())
    else if (handle) {
      await handle.cancel()
      let timer: number | undefined
      const settled = await Promise.race([
        handle.done.catch(() => undefined),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(resolve, CANCEL_GRACE_MS)
        }),
      ]).finally(() => clearTimeout(timer))
      if (settled) {
        liveTasks.delete(key)
        patch = resultPatch(settled, now())
      }
    } else if (task.sessionId) await ports.runner.interrupt(task.sessionId).catch(() => undefined)
    await settleTask(ports, checkout, record.id, task.findingId, ["pending", "running", "waiting"], patch)
  }
  void Promise.resolve(ports.changed?.(input.sessionID)).catch(() => undefined)
  return (await ports.store.get(checkout)).dispatches.find((item) => item.id === record.id)!
}

/**
 * Tasks cannot outlive the process that ran them: at start-up every unfinished task of a dead (or
 * unknown) process is settled from the child session's recorded outcome, or failed as interrupted.
 * A task owned by another process that is still running is left alone.
 */
export async function recoverDispatches(
  ports: DispatchPorts & { sessions: { get(input: { sessionID: string }): Promise<{ outcome?: string } | undefined> } },
  checkout: CheckoutContext,
  now: () => number,
) {
  const state = await ports.store.get(checkout)
  const open = state.dispatches.flatMap((record) =>
    (record.tasks ?? []).filter((task) => !TERMINAL.has(task.state)).map((task) => ({ record: record.id, task })),
  )
  for (const { record, task } of open) {
    const info = task.sessionId
      ? await ports.sessions.get({ sessionID: task.sessionId }).catch(() => undefined)
      : undefined
    const finished = info?.outcome === "succeeded" || info?.outcome === "interrupted"
    if (!finished && task.owner && task.owner !== ports.owner && ownerAlive(task.owner)) continue
    const patch: Partial<DispatchTask> =
      info?.outcome === "succeeded"
        ? { state: "done", endedAt: now() }
        : info?.outcome === "interrupted"
          ? { state: "cancelled", endedAt: now() }
          : { state: "failed", endedAt: now(), error: "Interrupted by a restart" }
    await settleTask(ports, checkout, record, task.findingId, ["pending", "running", "waiting"], patch)
  }
}
