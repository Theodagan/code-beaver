// The only result shapes that cross a plugin boundary. Plain data: no class,
// no Error instance, no SDK or schema object, so any plugin (or none) can read it.

/** A successful result carrying `data`. */
export function ok(data) {
  return { status: "ok", data }
}

/** The provider understood the request and declined it (validation, state, policy). */
export function refused(code, message) {
  if (typeof code !== "string" || !code) throw new TypeError("refused() requires a non-empty code")
  return { status: "refused", code, message: typeof message === "string" ? message : String(message ?? code) }
}

/** No compatible provider answered: not loaded, not reachable, or the wrong contract version. */
export function unavailable(reason) {
  return { status: "unavailable", reason: typeof reason === "string" && reason ? reason : "provider unavailable" }
}

const STATUSES = new Set(["ok", "refused", "unavailable"])

export function isEnvelope(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value) && STATUSES.has(value.status)
}
export const isOk = (value) => isEnvelope(value) && value.status === "ok"
export const isRefused = (value) => isEnvelope(value) && value.status === "refused"
export const isUnavailable = (value) => isEnvelope(value) && value.status === "unavailable"
