// Shared dispatch kit: plugin-owned child sessions that start the moment a user clicks, with the
// host's own completion notice posted back into the parent chat. Plain .mjs, duck-typed `session`,
// no @opencode import (same rule as the kernel). The kit keeps no durable state: the owning
// plugin persists task state and calls `transition` through its provider.
//
// Why this shape: a plugin cannot create a native tool row, and anything that makes the chat agent
// call a tool depends on a model turn and a queued prompt. A child session created with
// `session.create({ parentID, agent, model })` shows live in the Subagents tab, and a `synthetic`
// message carrying `metadata.source: "subagent"` renders as the TUI's native completion notice
// (`↳ <Agent> finished · <description>`, click opens the child). See
// docs/plans/fire-on-click-dispatch-f1c7e2/spike-results.md.

export const TASK_STATES = Object.freeze(["pending", "running", "waiting", "done", "failed", "cancelled"])

const NEXT = {
  pending: ["running", "cancelled", "failed"],
  running: ["waiting", "done", "failed", "cancelled"],
  waiting: ["running", "done", "failed", "cancelled"],
  done: [],
  failed: [],
  cancelled: [],
}

export const isTerminal = (state) => state === "done" || state === "failed" || state === "cancelled"
export const canTransition = (from, to) => (NEXT[from] ?? []).includes(to)

/** `providerID/modelID` or `providerID/modelID#variant`. */
export function parseModel(value) {
  if (typeof value !== "string") throw new TypeError("model must be a string")
  const [ref, variant] = value.split("#")
  const slash = ref.indexOf("/")
  if (slash <= 0 || slash === ref.length - 1) throw new TypeError(`Malformed model reference: ${value}`)
  return { providerID: ref.slice(0, slash), id: ref.slice(slash + 1), ...(variant ? { variant } : {}) }
}

export function formatModel(model) {
  const id = model.id ?? model.modelID
  return `${model.providerID}/${id}${model.variant ? `#${model.variant}` : ""}`
}

/**
 * Concurrency gate with resource keys. A task needs one slot and exclusive hold of every key;
 * acquisition is atomic over the whole set, so tasks cannot deadlock on each other's keys. FIFO,
 * but a waiter that cannot proceed never blocks a later one whose keys are free; a waiter skipped
 * more than `limit * 4` times is served next.
 */
export function createGate(options = {}) {
  const limit = Math.min(8, Math.max(1, Math.trunc(options.limit ?? 2)))
  const held = new Set()
  let active = 0
  const waiters = []
  const free = (keys) => keys.every((key) => !held.has(key))
  const take = (keys) => {
    active += 1
    for (const key of keys) held.add(key)
    let released = false
    return () => {
      if (released) return
      released = true
      active -= 1
      for (const key of keys) held.delete(key)
      pump()
    }
  }
  function pump() {
    while (active < limit) {
      const starving = waiters.find((waiter) => waiter.skipped > limit * 4)
      const pick = starving ?? waiters.find((waiter) => free(waiter.keys))
      if (!pick || !free(pick.keys)) return
      const index = waiters.indexOf(pick)
      // Every earlier waiter that could not run is passed over once.
      for (let position = 0; position < index; position += 1) waiters[position].skipped += 1
      waiters.splice(index, 1)
      pick.cleanup()
      pick.resolve(take(pick.keys))
    }
  }
  return {
    acquire(keys = [], signal) {
      const unique = [...new Set(keys)]
      return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(abortError())
        const waiter = { keys: unique, resolve, reject, skipped: 0, cleanup: () => {} }
        const onAbort = () => {
          const index = waiters.indexOf(waiter)
          if (index >= 0) waiters.splice(index, 1)
          reject(abortError())
        }
        waiter.cleanup = () => signal?.removeEventListener("abort", onAbort)
        signal?.addEventListener("abort", onAbort, { once: true })
        waiters.push(waiter)
        pump()
      })
    },
    get active() {
      return active
    },
    get waiting() {
      return waiters.length
    },
  }
}

function abortError() {
  const error = new Error("Aborted")
  error.name = "AbortError"
  return error
}

const NOTICE_STATE = { done: "completed", failed: "error", cancelled: "cancelled" }

/**
 * The exact `synthetic` message the TUI renders as its native subagent completion notice.
 * Only `description` and `metadata` are shown; `text` is what a later model turn would read.
 */
export function subagentNotice({ childID, agent, state, description, text }) {
  const hostState = NOTICE_STATE[state] ?? state
  const body = typeof text === "string" ? text : ""
  const safe = String(description ?? "").replaceAll('"', "'")
  return {
    description: String(description ?? ""),
    metadata: { source: "subagent", childID, agent, state: hostState },
    text: `<subagent sessionID="${childID}" state="${hostState}" description="${safe}">\n${body}\n</subagent>`,
  }
}

/** Last assistant text from a `session.context` result of unknown exact shape. */
export function finalText(context) {
  const messages = Array.isArray(context) ? context : (context?.messages ?? context?.data ?? [])
  if (!Array.isArray(messages)) return ""
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    const role = message?.type ?? message?.role
    if (role !== "assistant") continue
    const parts = Array.isArray(message.content) ? message.content : Array.isArray(message.parts) ? message.parts : []
    const text = parts
      .filter((part) => part?.type === "text" && typeof part.text === "string")
      .map((part) => part.text)
      .join("\n\n")
      .trim()
    if (text) return text
  }
  return ""
}

const OUTCOME = { succeeded: "done", failed: "failed", interrupted: "cancelled" }

/**
 * Runs tasks as child sessions of their parent chat. `start` returns at once; a task waits only on the
 * gate. Nothing here talks to the parent's model: the parent only receives the native notice, as
 * human-only text (`resume: false`).
 *
 * spec: { parentSessionID, agent, model?: "provider/model#variant" | ref, title, prompt,
 *         resources?: string[], location?: { directory } }
 * returns { started: Promise<childID|undefined>, done: Promise<Result>, cancel(): Promise<void> }
 * Result: { status: "done"|"failed"|"cancelled", childID?, text, error? }
 */
export function createRunner({ session, gate = createGate(), notify = true, maxText = 16000 }) {
  return {
    gate,
    start(spec) {
      const controller = new AbortController()
      let childID
      let releaseGate
      let cancelled = false
      let resolveStarted
      const started = new Promise((resolve) => (resolveStarted = resolve))
      const done = (async () => {
        const finish = async (status, text, error) => {
          const result = { status, ...(childID ? { childID } : {}), text: text.slice(0, maxText), ...(error ? { error } : {}) }
          if (notify && childID) {
            try {
              await session.synthetic({
                sessionID: spec.parentSessionID,
                ...subagentNotice({ childID, agent: spec.agent, state: status, description: spec.title, text: result.text || error || "" }),
                delivery: "steer",
                resume: false,
              })
            } catch {
              // The notice is a courtesy; a failed post never changes the task's outcome.
            }
          }
          return result
        }
        try {
          releaseGate = await gate.acquire(spec.resources ?? [], controller.signal)
        } catch {
          resolveStarted(undefined)
          return { status: "cancelled", text: "" }
        }
        try {
          if (cancelled) {
            resolveStarted(undefined)
            return { status: "cancelled", text: "" }
          }
          await spec.authorize?.()
          if (cancelled) {
            resolveStarted(undefined)
            return { status: "cancelled", text: "" }
          }
          const created = await session.create({
            parentID: spec.parentSessionID,
            title: spec.title,
            agent: spec.agent,
            ...(spec.model ? { model: typeof spec.model === "string" ? parseModel(spec.model) : spec.model } : {}),
            ...(spec.location ? { location: spec.location } : {}),
          })
          childID = created?.id ?? created?.data?.id
          if (typeof childID !== "string" || !childID) throw new Error("The host did not create a child session")
          resolveStarted(childID)
          if (notify) {
            try {
              // A second, later notice (done/failed/cancelled) follows from `finish`; this one lets
              // the user see the task start before the child has said anything.
              await session.synthetic({
                sessionID: spec.parentSessionID,
                ...subagentNotice({ childID, agent: spec.agent, state: "running", description: spec.title, text: "" }),
                delivery: "steer",
                resume: false,
              })
            } catch {
              // The notice is a courtesy; a failed post never changes the task's outcome.
            }
          }
          await session.prompt({ sessionID: childID, delivery: "steer", text: spec.prompt })
          await session.wait({ sessionID: childID })
          const info = await session.get({ sessionID: childID }).catch(() => undefined)
          const status = cancelled ? "cancelled" : (OUTCOME[info?.outcome] ?? "done")
          const text = finalText(await session.context?.({ sessionID: childID }).catch(() => undefined))
          return await finish(status, text, status === "failed" ? "The child session failed" : undefined)
        } catch (cause) {
          resolveStarted(childID)
          const message = cause instanceof Error ? cause.message : String(cause)
          return await finish(cancelled ? "cancelled" : "failed", "", cancelled ? undefined : message)
        } finally {
          releaseGate?.()
        }
      })()
      return {
        started,
        done,
        async cancel() {
          cancelled = true
          controller.abort()
          if (childID) await session.interrupt({ sessionID: childID, resume: false }).catch(() => undefined)
        },
      }
    },
  }
}
