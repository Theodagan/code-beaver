import type { ImplementerRunStatus, ImplementerStatus } from "../../../../contracts/review"
import type { CheckoutContext, ReviewStore } from "../../../findings/api.ts"

const TASK_STATUS: Record<string, ImplementerStatus> = {
  pending: "queued",
  running: "running",
  waiting: "running",
  done: "completed",
  failed: "failed",
  cancelled: "cancelled",
}

/** Progress from child sessions owned by the plugin. */
export async function dispatchStatus(ports: { store: ReviewStore }, checkout: CheckoutContext) {
  const state = await ports.store.get(checkout)
  const tasked = new Map<string, ImplementerRunStatus>()
  for (const record of [...state.dispatches].sort((left, right) => left.at - right.at))
    for (const task of record.tasks ?? [])
      tasked.set(task.findingId, {
        findingId: task.findingId,
        status: TASK_STATUS[task.state] ?? "queued",
        runId: record.id,
        taskId: task.findingId,
        revision: Math.max(task.endedAt ?? 0, task.startedAt ?? 0, record.at),
      })
  return {
    records: state.dispatches,
    runs: [...tasked.values()],
  }
}
