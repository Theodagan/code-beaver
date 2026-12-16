/** Only the explicit user-requested Check launcher may queue reviewer work. */
export interface CheckSession {
  /** Launch a dedicated child in the owning parent's conversation and canonical checkout. */
  launch(input: {
    parentSessionID: string
    agent: string
    location: { directory: string }
  }): Promise<{ childSessionID?: string; reason?: string }>
  prompt(input: { sessionID: string; id: string; delivery: "queue"; text: string }): Promise<unknown>
}

/** The slice of the host `session` domain the Check adapter uses. */
export interface CheckHostSession {
  create(input: unknown): Promise<unknown>
  prompt(input: unknown): Promise<unknown>
}
