// Host-equivalent RPC output validation for server tests. The OpenCode host decodes
// every handler result against the method's JSON Schema with Effect (undefined values
// fail as "Expected JSON value"; undeclared keys are silently stripped). Tests run the
// same decoder from the SDK's pinned Effect copy, with excess properties as errors so
// a field the schema forgot is caught instead of vanishing in production.

import { createRequire } from "node:module"
import { pathToFileURL } from "node:url"
import { codeBeaverV2Rpc } from "../contract/code-beaver.mjs"

const require = createRequire(import.meta.resolve("@opencode/plugin"))
const SchemaRepresentation = await import(pathToFileURL(require.resolve("effect/SchemaRepresentation")).href)
const Schema = await import(pathToFileURL(require.resolve("effect/Schema")).href)
const compiled = new Map()

/** Code Beaver's published contract; the default definition for the helpers below. */
export const contract = codeBeaverV2Rpc

export function validateRpcOutput(definition = contract, method, output) {
  const json = definition.methods[method]?.output
  if (!json) throw new Error(`Unknown RPC method: ${method}`)
  if (!compiled.has(json))
    compiled.set(
      json,
      SchemaRepresentation.fromJsonSchemaDocument({ dialect: "draft-2020-12", schema: json, definitions: {} }),
    )
  try {
    Schema.decodeUnknownSync(compiled.get(json))(output, { onExcessProperty: "error" })
  } catch (error) {
    throw new Error(`Invalid RPC output for ${method}: ${String(error.message).split("\n").slice(0, 3).join(" ")}`)
  }
  return output
}

// Wraps registered handlers so every call is checked at the RPC boundary.
export function validatedHandlers(definition = contract, methods) {
  return Object.fromEntries(
    Object.entries(methods).map(([name, handler]) => [
      name,
      async (input, context) => validateRpcOutput(definition, name, await handler(input, context)),
    ]),
  )
}
