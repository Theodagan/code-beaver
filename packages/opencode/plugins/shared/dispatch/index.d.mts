export type TaskState = "pending" | "running" | "waiting" | "done" | "failed" | "cancelled"
export const TASK_STATES: readonly TaskState[]
export function isTerminal(state: TaskState): boolean
export function canTransition(from: TaskState, to: TaskState): boolean

export interface ModelRef {
  providerID: string
  id?: string
  modelID?: string
  variant?: string
}
export function parseModel(value: string): { providerID: string; id: string; variant?: string }
export function formatModel(model: ModelRef): string

export interface Gate {
  acquire(keys: readonly string[] | undefined, signal?: AbortSignal): Promise<() => void>
  readonly active: number
  readonly waiting: number
}
export function createGate(options?: { limit?: number }): Gate

export function subagentNotice(input: {
  childID: string
  agent: string
  state: "running" | "done" | "failed" | "cancelled"
  description: string
  text?: string
}): { description: string; metadata: { source: "subagent"; childID: string; agent: string; state: string }; text: string }

export function finalText(context: unknown): string

export interface HostSession {
  create(input: Record<string, unknown>): Promise<{ id?: string; data?: { id?: string } } | undefined>
  prompt(input: Record<string, unknown>): Promise<unknown>
  wait(input: { sessionID: string }): Promise<unknown>
  get(input: { sessionID: string }): Promise<{ outcome?: string } | undefined>
  context?(input: { sessionID: string }): Promise<unknown>
  interrupt(input: { sessionID: string; resume: boolean }): Promise<unknown>
  synthetic(input: Record<string, unknown>): Promise<unknown>
}

export interface TaskSpec {
  parentSessionID: string
  agent: string
  model?: string | ModelRef
  title: string
  prompt: string
  resources?: readonly string[]
  location?: { directory: string }
  /** Runs after a slot is held and before any child exists; a throw fails the task without a child. */
  authorize?(): Promise<void>
}

export interface TaskResult {
  status: "done" | "failed" | "cancelled"
  childID?: string
  text: string
  error?: string
}

export interface TaskHandle {
  started: Promise<string | undefined>
  done: Promise<TaskResult>
  cancel(): Promise<void>
}

export function createRunner(options: { session: HostSession; gate?: Gate; notify?: boolean; maxText?: number }): {
  gate: Gate
  start(spec: TaskSpec): TaskHandle
}
