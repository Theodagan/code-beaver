/** Fields of one deferred issue document (`docs/issues`), as the shared writer accepts them. */
export interface DeferredIssueFields {
  mode: "create"
  title: string
  source: string
  severity: string
  type: string
  file: string
  line: string
  problem: string
  context: string
  violation: string
  fixSuggestion: string
}

/** The writer's parsed answer; callers still check `status === "written"` and the path's type. */
export interface DeferredIssueResult {
  status: string
  path?: string
  errors?: unknown
}

/** Writes a deferred issue document inside the checkout. */
export interface DeferredIssueWriter {
  write(fields: DeferredIssueFields, directory: string): Promise<DeferredIssueResult>
}
