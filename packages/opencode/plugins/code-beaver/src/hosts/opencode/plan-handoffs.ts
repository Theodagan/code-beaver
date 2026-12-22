// Plan dispatch hands findings to Plan in the user's own chat without posting them as chat
// content. OpenCode builds every model request from the saved conversation, and text a plugin
// adds in the `context` hook is never saved, so a packet added only once is gone from the next
// step (after Plan's first tool call) and from every later turn. Instead, each packet is kept in
// the plugin's own storage and spliced back after its visible "Dispatching …" line in every
// request of that session, including compaction, so the summary keeps it too. A reverted or
// compacted-away line takes its packet with it.

type Storage = {
  get(key: string): Promise<unknown>
  set(key: string, value: never): Promise<void>
}

export interface PlanHandoff {
  /** The dispatch record id. */
  id: string
  /** The visible line the packet follows; unique per dispatch. */
  anchor: string
  /** The packet, as model input. */
  text: string
  at: number
}

type ContextMessage = { role: string; content: unknown }

/** How many hand-offs a session keeps; older ones have long been compacted away. */
const KEEP = 20
const key = (sessionID: string) => `code-beaver:v2:plan-handoffs:${sessionID}`

const textOf = (message: ContextMessage): string =>
  typeof message.content === "string"
    ? message.content
    : Array.isArray(message.content)
      ? message.content
          .map((part) => (part && typeof part === "object" && "text" in part ? String((part as { text: unknown }).text) : ""))
          .join("\n")
      : ""

/** Inserts each packet right after the user message carrying its anchor. Pure; returns the count. */
export function spliceHandoffs(messages: ContextMessage[], handoffs: readonly PlanHandoff[]): number {
  let added = 0
  for (const handoff of handoffs) {
    const at = messages.findIndex((message) => message.role === "user" && textOf(message).includes(handoff.anchor))
    if (at === -1) continue
    const next = messages[at + 1]
    if (next && next.role === "user" && textOf(next) === handoff.text) continue
    messages.splice(at + 1, 0, { role: "user", content: [{ type: "text", text: handoff.text }] })
    added++
  }
  return added
}

export function createPlanHandoffs(storage: Storage) {
  const read = async (sessionID: string): Promise<PlanHandoff[]> => {
    const value = await storage.get(key(sessionID))
    return Array.isArray(value) ? (value as PlanHandoff[]) : []
  }
  return {
    read,
    async remember(sessionID: string, handoff: PlanHandoff): Promise<void> {
      const kept = (await read(sessionID)).filter((item) => item.id !== handoff.id)
      kept.push(handoff)
      await storage.set(key(sessionID), kept.slice(-KEEP) as never)
    },
    /** Splices the session's packets into one model request (agent loop or compaction). */
    async apply(event: { sessionID: string; messages?: unknown }): Promise<number> {
      if (!Array.isArray(event.messages)) return 0
      const handoffs = await read(event.sessionID)
      return handoffs.length ? spliceHandoffs(event.messages as ContextMessage[], handoffs) : 0
    },
  }
}
