export type QueueLevel = "control" | "normal"

export interface RequestQueue {
  /** Runs `job` after every job queued ahead of it. `control` jobs are taken before waiting `normal` ones. */
  run<T>(level: QueueLevel, job: () => Promise<T> | T): Promise<T>
  /** Jobs waiting plus the one running. */
  size(): number
}

interface Entry {
  job: () => Promise<unknown> | unknown
  resolve: (value: unknown) => void
  reject: (cause: unknown) => void
}

/**
 * One plugin-wide serial queue: Code Beaver handles one request at a time, so every job reads the
 * state the previous job left. A running job is never preempted; `control` jobs (stop, recover)
 * only jump ahead of jobs that have not started. A failing job rejects its own caller and never
 * stops the queue. Jobs must not await `run` from inside a job (that would deadlock); firing a
 * follow-up without awaiting it is fine.
 */
export function createRequestQueue(): RequestQueue {
  const lanes: Record<QueueLevel, Entry[]> = { control: [], normal: [] }
  let running = false

  const next = (): Entry | undefined => lanes.control.shift() ?? lanes.normal.shift()

  async function drain() {
    if (running) return
    running = true
    try {
      for (let entry = next(); entry; entry = next()) {
        try {
          entry.resolve(await entry.job())
        } catch (cause) {
          entry.reject(cause)
        }
      }
    } finally {
      running = false
    }
  }

  return {
    run<T>(level: QueueLevel, job: () => Promise<T> | T) {
      return new Promise<T>((resolve, reject) => {
        lanes[level].push({ job, resolve: resolve as (value: unknown) => void, reject })
        void drain()
      })
    },
    size: () => lanes.control.length + lanes.normal.length + (running ? 1 : 0),
  }
}

/** Runs the job directly: for callers and tests that have no queue. */
export const immediateQueue: RequestQueue = { run: (_level, job) => Promise.resolve().then(job), size: () => 0 }
