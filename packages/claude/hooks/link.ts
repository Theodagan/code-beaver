// One held connection to the daemon (through `nc -U`): calls and events on the same socket.
// The daemon keeps a host's registration and claims exactly as long as this connection lives.

import type { EngineInterface } from 'claude-code'

export type Send = <T = unknown>(method: string, params?: Record<string, unknown>) => Promise<T>

export type Handlers = {
  /** Runs once the connection is open; replies arrive while it works. */
  onOpen: (send: Send) => Promise<void>
  onEvent: (method: string, params: unknown) => void
  onError: (error: unknown) => void
}

type Waiting = { resolve: (value: never) => void; reject: (error: unknown) => void }

/** Serves one connection until it ends. Answers whether the daemon ever spoke on it. */
export async function runLink($: EngineInterface, socket: string, handlers: Handlers): Promise<boolean> {
  const { token } = await $.process.open({ argv: ['nc', '-U', socket] })
  const waiting = new Map<number, Waiting>()
  let next = 0
  let buffer = ''
  let heard = false

  const send: Send = <T,>(method: string, params: Record<string, unknown> = {}) =>
    new Promise<T>((resolve, reject) => {
      const id = ++next
      waiting.set(id, { resolve, reject })
      $.process.send({ token, text: `${JSON.stringify({ id, method, params })}\n` }).catch(reject)
    })

  try {
    void handlers.onOpen(send).catch(handlers.onError)
    for (;;) {
      const piece = await $.process.read({ token })
      if ('exit' in piece) break
      if (piece.stream !== 'stdout' || !('text' in piece)) continue
      buffer += piece.text
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.trim()) continue
        const message = JSON.parse(line) as {
          id?: number
          method?: string
          params?: unknown
          result?: never
          error?: { message: string }
        }
        heard = true
        if (message.method !== undefined && message.id === undefined) {
          handlers.onEvent(message.method, message.params)
          continue
        }
        const call = waiting.get(message.id!)
        if (!call) continue
        waiting.delete(message.id!)
        if (message.error) call.reject(new Error(message.error.message))
        else call.resolve(message.result as never)
      }
    }
  } finally {
    for (const call of waiting.values()) call.reject(new Error('The Code Beaver daemon went away'))
    waiting.clear()
    await $.process.close({ token }).catch(() => {})
  }
  return heard
}
