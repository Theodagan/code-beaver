/** SDK RPC failures are plain JSON objects, not necessarily Error instances. */
export function errorMessage(cause: unknown): string {
  if (typeof cause === "string" && cause.trim()) return cause
  if (
    cause &&
    typeof cause === "object" &&
    "message" in cause &&
    typeof cause.message === "string" &&
    cause.message.trim()
  )
    return cause.message
  return "Code Beaver request failed"
}
