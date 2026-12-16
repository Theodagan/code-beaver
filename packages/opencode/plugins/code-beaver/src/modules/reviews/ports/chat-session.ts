export type JsonValue = string | number | boolean | null | JsonValue[] | { readonly [key: string]: JsonValue }
export type JsonRecord = { readonly [key: string]: JsonValue }

/** What Code Beaver reads back from a host chat session. */
export interface ChatSessionInfo {
  id: string
  parentID?: string
  agent?: string
  location?: { directory?: string }
  outcome?: string
}

export interface ChatPrompt {
  sessionID: string
  id: string
  delivery: "queue" | "steer"
  text: string
  metadata?: JsonRecord
}

/**
 * The host conversation API the application uses. Failures keep the host's shape:
 * a missing session rejects with `{ status: 404 }` or `{ type: "session.not_found" }`.
 * There is deliberately no `create`: reviews and dispatches run in the user's own session.
 * `get`/`interrupt`/`wait` remain for stopping retired legacy (v1) children only.
 */
export interface ChatSession {
  prompt(input: ChatPrompt): Promise<unknown>
  get(input: { sessionID: string }): Promise<ChatSessionInfo>
  interrupt(input: { sessionID: string; resume: boolean }): Promise<unknown>
  wait(input: { sessionID: string }): Promise<unknown>
  switchAgent(input: { sessionID: string; agent: string }): Promise<unknown>
  /** `modelID` for consistency with `DispatchModel`; the adapter translates to the host's `id`. */
  switchModel(input: {
    sessionID: string
    model: { providerID: string; modelID: string; variant?: string }
  }): Promise<unknown>
  /** Appends a non-model message to a session transcript. */
  synthetic(input: { sessionID: string; text: string }): Promise<unknown>
}
