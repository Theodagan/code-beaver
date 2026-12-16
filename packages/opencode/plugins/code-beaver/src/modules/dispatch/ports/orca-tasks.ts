/** One Orca orchestration task, as `orca orchestration task-list --json --brief` reports it. */
export interface OrcaTask {
  id: string
  title: string
  /** pending | ready | dispatched | completed | failed | blocked (Orca's task-update values). */
  status: string
  /** The worker's reported subject or outcome, when the task settled with one. */
  summary?: string
}

/** Read-only view of an Orca Run's tasks. Never starts, stops, or mutates Orca work. */
export interface OrcaTasks {
  /** `run` absent: the Run bound to the calling terminal (Orca's own scoping). */
  list(input: { run?: string; signal?: AbortSignal }): Promise<{ runId?: string; tasks: OrcaTask[] }>
}
