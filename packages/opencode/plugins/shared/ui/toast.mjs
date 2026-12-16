import { formatError } from "./text.mjs"

// Every toast is titled with the product name; the variant carries the severity.
export function notify(ctx, { product, message, variant = "info", sessionID, duration }) {
  ctx?.ui?.toast?.show({
    title: product,
    message: message instanceof Error ? formatError(message) : String(message ?? ""),
    variant,
    ...(sessionID ? { sessionID } : {}),
    ...(duration ? { duration } : {}),
  })
}
