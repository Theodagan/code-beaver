import type { JsonSchema } from "effect"

export const jsonObject = (properties: Record<string, unknown>, required = Object.keys(properties)) =>
  ({
    type: "object",
    properties,
    required,
    additionalProperties: false,
  }) as JsonSchema.JsonSchema & { readonly type: "object" }

/** The host validates JSON Schema before calling these unknown-input handlers. */
export function jsonHandlers<H extends Record<string, (input: never, context?: unknown) => Promise<unknown>>>(
  handlers: H,
) {
  return Object.fromEntries(
    Object.entries(handlers).map(([name, handler]) => [
      name,
      (input: unknown, context?: unknown) => handler(input as never, context),
    ]),
  ) as { [K in keyof H]: (input: unknown, context?: unknown) => ReturnType<H[K]> }
}
