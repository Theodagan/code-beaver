import type { DispatchModel } from "../../../contracts/review"

export interface TaskRunSpec {
  parentSessionID: string
  agent: string
  model?: DispatchModel
  title: string
  prompt: string
  /** Equal keys never run concurrently (the finding's file). */
  resources: string[]
  location?: { directory: string }
  /** Runs after a concurrency slot is held and before any child exists; a throw fails the task. */
  authorize?: () => Promise<void>
}

export interface TaskRunResult {
  status: "done" | "failed" | "cancelled"
  childID?: string
  text: string
  error?: string
}

export interface TaskRunHandle {
  /** The child session ID once it exists; undefined when the task never started. */
  started: Promise<string | undefined>
  done: Promise<TaskRunResult>
  cancel(): Promise<void>
}

/**
 * Plugin-owned child sessions. `start` returns at once; nothing here queues a prompt in the
 * user's chat or involves the chat agent. The parent receives the host's native subagent notice.
 */
export interface TaskRunner {
  start(spec: TaskRunSpec): TaskRunHandle
  /** Stops a child that outlived the process that started it. */
  interrupt(childSessionID: string): Promise<void>
}
