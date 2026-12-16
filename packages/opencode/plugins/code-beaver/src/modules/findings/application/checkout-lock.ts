const registry = globalThis as unknown as Record<symbol, unknown>
const operations = (registry[Symbol.for("code-beaver.v2.checkout-operations")] ??= new Map<
  string,
  Promise<unknown>
>()) as Map<string, Promise<unknown>>

/** Serializes admission, cancellation and patch writes across plugin instances. */
export function checkoutOperation<T>(checkoutId: string, work: () => Promise<T>): Promise<T> {
  const next = (operations.get(checkoutId) ?? Promise.resolve()).catch(() => undefined).then(work)
  operations.set(checkoutId, next)
  return next.finally(() => {
    if (operations.get(checkoutId) === next) operations.delete(checkoutId)
  })
}

/** Active statuses of retired legacy (v1) child assignments, still inspected by maintenance. */
export const ACTIVE_JOBS = ["creating", "running", "uncertain", "result-submitted"]

/** Plugin-owned writers are patch attempts; a dispatch hand-off is a chat message, not a writer. */
export function assertNoWriter(state: { patchAttempts: { status: string }[] }) {
  if (state.patchAttempts.some((attempt) => ["applying", "uncertain"].includes(attempt.status))) {
    throw new Error("A plugin-owned writer already owns this checkout. Inspect or stop it before continuing.")
  }
}
