// Plugin contracts: SDK-free definitions on the provider side, degrading
// connections on the consumer side.
//
// Split of responsibilities
// - `defineContract` builds a plain `{ id, methods, events }` object from JSON-schema
//   factories. That object already has the shape `Rpc.define` (@opencode/schema/rpc)
//   accepts and returns unchanged, so a host adapter may pass it to `Rpc.define`, or
//   straight to `ctx.rpc.register` / `ctx.client.rpc` / `ctx.rpc`, without the kernel
//   importing the SDK. `version` and `capabilities` are non-enumerable metadata so the
//   host never sees keys it does not know.
// - Every contract gets a `describe` method returning `{ id, version, capabilities }`;
//   providers answer it with `describeHandler(contract)`.
// - `connect(rpcApi, contract)` is the consumer side. `rpcApi` is any function with the
//   `RpcApi` shape (`definition => client`), e.g. `ctx.rpc` on a server plugin or
//   `ctx.client.rpc` in a TUI. Calls resolve to envelopes: a missing provider or a
//   provider on another major version is `unavailable(...)`, never a throw.

import { isOk, ok, refused, unavailable } from "./envelope.mjs"

export const DESCRIBE = "describe"
const RESERVED_ERROR = /^rpc\./
const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/

/** Small JSON-schema kit handed to every factory, so contracts never need Zod or Effect. */
export const schema = Object.freeze({
  string: (extra = {}) => ({ type: "string", ...extra }),
  text: (extra = {}) => ({ type: "string", minLength: 1, ...extra }),
  integer: (extra = {}) => ({ type: "integer", ...extra }),
  number: (extra = {}) => ({ type: "number", ...extra }),
  boolean: () => ({ type: "boolean" }),
  literal: (value) => ({ const: value }),
  oneOf: (values) => ({ enum: [...values] }),
  array: (items, extra = {}) => ({ type: "array", items, ...extra }),
  record: (values) => ({ type: "object", additionalProperties: values }),
  any: () => ({ type: "object", additionalProperties: true }),
  object: (properties, required = Object.keys(properties), extra = {}) => ({
    type: "object",
    properties,
    required: [...required],
    additionalProperties: false,
    ...extra,
  }),
})

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value)

function describeMethod() {
  return {
    // Permissive input: consumers may pass routing fields (sessionID, location) they pass everywhere.
    input: { type: "object", additionalProperties: true },
    output: schema.object({
      id: schema.text(),
      version: schema.text(),
      capabilities: schema.array(schema.text()),
    }),
  }
}

/**
 * @param {{ id: string, version: string, methods: Record<string, (s: typeof schema) => { input: object, output: object, errors?: Record<string, object> }>, events?: Record<string, (s: typeof schema) => object> }} spec
 */
export function defineContract({ id, version, methods, events = {} }) {
  if (typeof id !== "string" || !/^[a-z0-9][a-z0-9._-]*$/.test(id)) throw new TypeError(`Invalid contract id: ${id}`)
  if (typeof version !== "string" || !SEMVER.test(version))
    throw new TypeError(`Contract ${id} version must be semver (x.y.z): ${version}`)
  if (!isObject(methods)) throw new TypeError(`Contract ${id} needs a methods table`)
  if (Object.hasOwn(methods, DESCRIBE)) throw new TypeError(`Contract ${id}: "${DESCRIBE}" is reserved by the kernel`)
  if (Object.hasOwn(methods, "events")) throw new TypeError(`Contract ${id}: a method may not be named "events"`)

  const builtMethods = {}
  for (const [name, factory] of Object.entries(methods)) {
    if (typeof factory !== "function") throw new TypeError(`Contract ${id}.${name} must be a schema factory`)
    const method = factory(schema)
    if (!isObject(method) || !isObject(method.input) || !isObject(method.output))
      throw new TypeError(`Contract ${id}.${name} factory must return { input, output } JSON schemas`)
    const reserved = Object.keys(method.errors ?? {}).find((error) => RESERVED_ERROR.test(error))
    if (reserved) throw new TypeError(`Contract ${id}.${name}: error names starting with "rpc." are reserved: ${reserved}`)
    builtMethods[name] = method
  }
  builtMethods[DESCRIBE] = describeMethod()

  const builtEvents = {}
  for (const [name, factory] of Object.entries(events)) {
    if (typeof factory !== "function") throw new TypeError(`Contract ${id} event ${name} must be a schema factory`)
    const eventSchema = factory(schema)
    if (!isObject(eventSchema) || eventSchema.type !== "object")
      throw new TypeError(`Contract ${id} event ${name} must be an object JSON schema`)
    builtEvents[name] = { schema: eventSchema }
  }

  const definition = { id, methods: builtMethods, events: builtEvents }
  Object.defineProperties(definition, {
    version: { value: version, enumerable: false },
    capabilities: { value: Object.freeze(Object.keys(methods)), enumerable: false },
  })
  return Object.freeze(definition)
}

/** `{ id, version, capabilities }` of a contract built by `defineContract`. */
export function describeContract(contract) {
  if (!contract?.version) throw new TypeError("Not a kernel contract (missing version)")
  return { id: contract.id, version: contract.version, capabilities: [...contract.capabilities] }
}

/** Provider-side handler for the kernel `describe` method. */
export function describeHandler(contract) {
  const description = describeContract(contract)
  return async () => structuredClone(description)
}

const major = (version) => SEMVER.exec(version ?? "")?.[1]

/** Same contract id and same major version. */
export function compatible(described, contract) {
  return (
    isObject(described) &&
    described.id === contract.id &&
    major(described.version) !== undefined &&
    major(described.version) === major(contract.version)
  )
}

const UNAVAILABLE_TYPES = new Set(["rpc.unavailable", "rpc.method_not_found"])
const errorType = (error) => (isObject(error) || error instanceof Error ? error.type : undefined)
const errorMessage = (error) => (error instanceof Error ? error.message : String(error?.message ?? error))
const missingProvider = (error) => UNAVAILABLE_TYPES.has(errorType(error)) || error?.status === 404

/**
 * Consumer side. Returns `{ describe(), call(method, input, options), methods }`; every
 * call resolves to an envelope. Handshake (`describe`) runs lazily, is cached on success
 * and retried after an unavailable result, so a provider loaded later is picked up.
 */
export function connect(rpcApi, contract) {
  if (!contract?.version) throw new TypeError("connect() needs a contract built by defineContract")
  let client
  let handshake

  async function shake() {
    if (typeof rpcApi !== "function") return unavailable(`No RPC API to reach ${contract.id}`)
    try {
      client ??= rpcApi(contract)
    } catch (error) {
      return unavailable(`${contract.id}: ${errorMessage(error)}`)
    }
    let described
    try {
      described = await client[DESCRIBE]({})
    } catch (error) {
      return missingProvider(error)
        ? unavailable(`${contract.id} provider is not loaded (${errorMessage(error)})`)
        : unavailable(`${contract.id} provider did not describe itself (${errorMessage(error)})`)
    }
    if (!compatible(described, contract))
      return unavailable(
        `${contract.id} version mismatch: provider ${described?.id ?? "?"}@${described?.version ?? "?"}, consumer needs ${contract.version}`,
      )
    return ok(described)
  }

  function ready() {
    handshake ??= shake().then((result) => {
      if (!isOk(result)) {
        // Retry from scratch next time: the provider (or the RPC domain) may load later.
        handshake = undefined
        client = undefined
      }
      return result
    })
    return handshake
  }

  async function call(method, input, options) {
    if (method === DESCRIBE) return ready()
    if (!Object.hasOwn(contract.methods, method))
      return refused("unknown_method", `${contract.id} has no method ${String(method)}`)
    const handshakeResult = await ready()
    if (!isOk(handshakeResult)) return handshakeResult
    try {
      return ok(await client[method](input, options))
    } catch (error) {
      if (missingProvider(error)) {
        handshake = undefined
        client = undefined
        return unavailable(`${contract.id} provider went away (${errorMessage(error)})`)
      }
      return refused(errorType(error) ?? "error", errorMessage(error))
    }
  }

  const methods = Object.fromEntries(
    Object.keys(contract.methods).map((name) => [name, (input, options) => call(name, input, options)]),
  )
  return { describe: ready, call, methods }
}
