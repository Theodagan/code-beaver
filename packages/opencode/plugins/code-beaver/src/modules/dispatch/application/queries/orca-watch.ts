// `dispatch({ backend: "orca" })`: an inline view of Orca work, not an executor. It polls the Run's
// tasks, refreshes the tool call's live title only when the snapshot changes, and returns once every
// watched task has settled. Orca keeps all state; nothing is recorded here.
import type { OrcaTask, OrcaTasks } from "../../ports/orca-tasks.ts"

export const ORCA_SETTLED = new Set(["completed", "failed"])
const ORCA_ACTIVE = new Set(["dispatched"])

export interface OrcaWatchPorts {
  orca: OrcaTasks
  /** Optional one-line recap of changed task statuses (e.g. a small local model); falls back to counts. */
  recap?: (text: string, signal?: AbortSignal) => Promise<string | undefined>
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}

export interface OrcaWatchInput {
  run?: string
  description: string
  progress?: (title: string) => Promise<void>
  signal?: AbortSignal
  intervalMs?: number
  /** Stop after this many polls even if tasks are still open (default: unbounded until abort). */
  maxPolls?: number
}

export interface OrcaWatchResult {
  status: "settled" | "cancelled" | "stopped"
  runId?: string
  counts: OrcaCounts
  tasks: OrcaTask[]
  text: string
}

export interface OrcaCounts {
  running: number
  waiting: number
  done: number
  failed: number
  blocked: number
}

export function orcaCounts(tasks: readonly OrcaTask[]): OrcaCounts {
  const counts: OrcaCounts = { running: 0, waiting: 0, done: 0, failed: 0, blocked: 0 }
  for (const task of tasks) {
    if (task.status === "completed") counts.done++
    else if (task.status === "failed") counts.failed++
    else if (task.status === "blocked") counts.blocked++
    else if (ORCA_ACTIVE.has(task.status)) counts.running++
    else counts.waiting++
  }
  return counts
}

export const orcaTitle = (counts: OrcaCounts) =>
  `orca · ${counts.running} running · ${counts.waiting} waiting · ${counts.done} done · ${counts.failed} failed` +
  (counts.blocked ? ` · ${counts.blocked} blocked` : "")

const fingerprint = (tasks: readonly OrcaTask[]) =>
  tasks.map((task) => `${task.id}:${task.status}`).sort().join("|")

const describeChanges = (previous: Map<string, string>, tasks: readonly OrcaTask[]) =>
  tasks
    .filter((task) => previous.get(task.id) !== task.status)
    .map((task) => `${task.title}: ${previous.get(task.id) ?? "new"} -> ${task.status}${task.summary ? ` (${task.summary})` : ""}`)
    .join("\n")

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true })
  })

/** A blocked task waits on a human or a gate; it never settles by itself, so it ends the watch too. */
const allSettled = (tasks: readonly OrcaTask[]) =>
  tasks.length > 0 && tasks.every((task) => ORCA_SETTLED.has(task.status) || task.status === "blocked")

export async function watchOrca(ports: OrcaWatchPorts, input: OrcaWatchInput): Promise<OrcaWatchResult> {
  const sleep = ports.sleep ?? defaultSleep
  const interval = Math.max(1000, input.intervalMs ?? 5000)
  let lastPrint = ""
  const lastStatus = new Map<string, string>()
  let runId: string | undefined
  let tasks: OrcaTask[] = []
  let polls = 0
  const finish = (status: OrcaWatchResult["status"]): OrcaWatchResult => {
    const counts = orcaCounts(tasks)
    const lines = tasks.map((task) => `- ${task.title}: ${task.status}${task.summary ? ` — ${task.summary}` : ""}`)
    return { status, ...(runId ? { runId } : {}), counts, tasks, text: [orcaTitle(counts), ...lines].join("\n") }
  }
  while (true) {
    if (input.signal?.aborted) return finish("cancelled")
    const snapshot = await ports.orca.list({ ...(input.run ? { run: input.run } : {}), ...(input.signal ? { signal: input.signal } : {}) })
    runId = snapshot.runId ?? runId
    tasks = snapshot.tasks
    polls++
    const print = fingerprint(tasks)
    if (print !== lastPrint) {
      const changes = describeChanges(lastStatus, tasks)
      let title = orcaTitle(orcaCounts(tasks))
      if (ports.recap && changes) {
        const recap = await ports.recap(changes, input.signal).catch(() => undefined)
        if (recap?.trim()) title = `orca · ${recap.trim().split("\n")[0]!.slice(0, 120)}`
      }
      await input.progress?.(title).catch(() => undefined)
      lastPrint = print
      lastStatus.clear()
      for (const task of tasks) lastStatus.set(task.id, task.status)
    }
    if (allSettled(tasks)) return finish("settled")
    if (input.maxPolls !== undefined && polls >= input.maxPolls) return finish("stopped")
    await sleep(interval, input.signal)
  }
}
