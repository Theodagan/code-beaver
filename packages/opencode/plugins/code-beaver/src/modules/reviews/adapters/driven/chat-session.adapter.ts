import type { ChatPrompt, ChatSession, ChatSessionInfo } from "../../ports/chat-session.ts"

/** The slice of the host's `session` domain this adapter calls. */
export interface HostSessionApi {
  prompt(input: ChatPrompt): Promise<unknown>
  get(input: { sessionID: string }): Promise<ChatSessionInfo>
  interrupt(input: { sessionID: string; resume: boolean }): Promise<unknown>
  wait(input: { sessionID: string }): Promise<unknown>
  switchAgent(input: { sessionID: string; agent: string }): Promise<unknown>
  switchModel(input: {
    sessionID: string
    model: { id: string; providerID: string; variant?: string }
  }): Promise<unknown>
  synthetic(input: { sessionID: string; text: string }): Promise<unknown>
}

/**
 * Delegates to `host.session` at call time (never a captured method), so host errors
 * and any later host replacement pass through unchanged.
 */
export function createChatSession(host: { readonly session: HostSessionApi }): ChatSession {
  return {
    prompt: (input) => host.session.prompt(input),
    get: (input) => host.session.get(input),
    interrupt: (input) => host.session.interrupt(input),
    wait: (input) => host.session.wait(input),
    switchAgent: (input) => host.session.switchAgent(input),
    switchModel: (input) =>
      host.session.switchModel({
        sessionID: input.sessionID,
        model: {
          providerID: input.model.providerID,
          id: input.model.modelID,
          ...(input.model.variant ? { variant: input.model.variant } : {}),
        },
      }),
    synthetic: (input) => host.session.synthetic(input),
  }
}
