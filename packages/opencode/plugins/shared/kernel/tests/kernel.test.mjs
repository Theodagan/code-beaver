import { test } from "node:test"
import assert from "node:assert/strict"
import { isEnvelope, isOk, isRefused, isUnavailable, ok, refused, unavailable } from "../envelope.mjs"
import { compatible, connect, defineContract, describeContract, describeHandler, schema } from "../contract.mjs"

test("envelopes are plain data with exactly three shapes", () => {
  assert.deepEqual(ok({ n: 1 }), { status: "ok", data: { n: 1 } })
  assert.deepEqual(refused("stale", "Refresh first"), { status: "refused", code: "stale", message: "Refresh first" })
  assert.deepEqual(unavailable("not loaded"), { status: "unavailable", reason: "not loaded" })
  assert.equal(unavailable().reason, "provider unavailable")
  assert.throws(() => refused(""), /non-empty code/)
  assert.ok(isOk(ok(undefined)) && !isOk(refused("x")))
  assert.ok(isRefused(refused("x")) && !isRefused(unavailable()))
  assert.ok(isUnavailable(unavailable()) && !isUnavailable(ok(1)))
  for (const value of [null, undefined, "ok", [], { status: "done" }]) assert.equal(isEnvelope(value), false)
  assert.equal(JSON.stringify(JSON.parse(JSON.stringify(ok([1])))), JSON.stringify(ok([1])))
})

const demo = () =>
  defineContract({
    id: "demo",
    version: "1.2.0",
    methods: {
      "item.get": (s) => ({ input: s.object({ id: s.text() }), output: s.any() }),
      "item.list": (s) => ({ input: s.object({}, []), output: s.object({ items: s.array(s.text()) }) }),
    },
    events: { changed: (s) => s.object({ id: s.text() }, []) },
  })

test("defineContract builds an Rpc.define-compatible definition plus describe", () => {
  const contract = demo()
  assert.deepEqual(Object.keys(contract), ["id", "methods", "events"], "only Rpc.Definition keys are enumerable")
  assert.equal(contract.id, "demo")
  assert.equal(contract.version, "1.2.0")
  assert.deepEqual([...contract.capabilities], ["item.get", "item.list"])
  assert.deepEqual(Object.keys(contract.methods), ["item.get", "item.list", "describe"])
  assert.deepEqual(contract.methods["item.get"].input, {
    type: "object",
    properties: { id: { type: "string", minLength: 1 } },
    required: ["id"],
    additionalProperties: false,
  })
  assert.deepEqual(contract.events.changed.schema.type, "object")
  assert.deepEqual(describeContract(contract), { id: "demo", version: "1.2.0", capabilities: ["item.get", "item.list"] })
  assert.ok(Object.isFrozen(contract))
  assert.deepEqual(schema.literal(true), { const: true })
})

test("defineContract refuses reserved or malformed declarations", () => {
  const method = (s) => ({ input: s.any(), output: s.any() })
  assert.throws(() => defineContract({ id: "x", version: "1", methods: {} }), /semver/)
  assert.throws(() => defineContract({ id: "Bad Id", version: "1.0.0", methods: {} }), /Invalid contract id/)
  assert.throws(() => defineContract({ id: "x", version: "1.0.0", methods: { describe: method } }), /reserved/)
  assert.throws(() => defineContract({ id: "x", version: "1.0.0", methods: { events: method } }), /events/)
  assert.throws(() => defineContract({ id: "x", version: "1.0.0", methods: { a: { input: {}, output: {} } } }), /factory/)
  assert.throws(
    () =>
      defineContract({
        id: "x",
        version: "1.0.0",
        methods: { a: (s) => ({ input: s.any(), output: s.any(), errors: { "rpc.boom": s.any() } }) },
      }),
    /reserved/,
  )
  assert.throws(
    () => defineContract({ id: "x", version: "1.0.0", methods: {}, events: { e: (s) => s.text() } }),
    /object JSON schema/,
  )
})

/** A fake `RpcApi`: `definition => client`, backed by registered providers. */
function fakeRpc(providers) {
  return (definition) =>
    Object.fromEntries(
      Object.keys(definition.methods).map((name) => [
        name,
        async (input) => {
          const provider = providers.get(definition.id)
          if (!provider) throw Object.assign(new Error(`${definition.id} not registered`), { type: "rpc.unavailable" })
          const handler = provider[name]
          if (!handler) throw Object.assign(new Error(`${name} not found`), { type: "rpc.method_not_found" })
          return handler(input)
        },
      ]),
    )
}

test("connect: a missing provider degrades to unavailable, never throws", async () => {
  const contract = demo()
  const connection = connect(fakeRpc(new Map()), contract)
  const result = await connection.methods["item.get"]({ id: "1" })
  assert.ok(isUnavailable(result), JSON.stringify(result))
  assert.match(result.reason, /not loaded/)
  assert.ok(isUnavailable(await connect(undefined, contract).call("item.list", {})))
  assert.ok(
    isUnavailable(
      await connect(() => {
        throw new Error("no rpc domain")
      }, contract).call("item.list", {}),
    ),
  )
})

test("connect: a provider on another major version, or without describe, is unavailable", async () => {
  const contract = demo()
  const v2 = defineContract({ id: "demo", version: "2.0.0", methods: { "item.get": (s) => ({ input: s.any(), output: s.any() }) } })
  const mismatch = connect(fakeRpc(new Map([["demo", { describe: describeHandler(v2), "item.get": async () => ({}) }]])), contract)
  const result = await mismatch.call("item.get", { id: "1" })
  assert.ok(isUnavailable(result))
  assert.match(result.reason, /version mismatch: provider demo@2\.0\.0, consumer needs 1\.2\.0/)
  const legacy = connect(fakeRpc(new Map([["demo", { "item.get": async () => ({}) }]])), contract)
  assert.ok(isUnavailable(await legacy.call("item.get", { id: "1" })))
})

test("connect: a compatible provider answers ok; its failures are refused", async () => {
  const contract = demo()
  const provider = defineContract({
    id: "demo",
    version: "1.9.3",
    methods: { "item.get": (s) => ({ input: s.any(), output: s.any() }), "item.list": (s) => ({ input: s.any(), output: s.any() }) },
  })
  let describes = 0
  const providers = new Map([
    [
      "demo",
      {
        describe: async () => {
          describes += 1
          return describeHandler(provider)()
        },
        "item.get": async ({ id }) => ({ id }),
        "item.list": async () => {
          throw Object.assign(new Error("Refresh first"), { type: "stale" })
        },
      },
    ],
  ])
  const connection = connect(fakeRpc(providers), contract)
  assert.deepEqual(await connection.call("item.get", { id: "7" }), ok({ id: "7" }))
  assert.deepEqual(await connection.methods["item.list"]({}), refused("stale", "Refresh first"))
  assert.deepEqual(await connection.call("nope", {}), refused("unknown_method", "demo has no method nope"))
  const described = await connection.describe()
  assert.ok(isOk(described))
  assert.equal(described.data.version, "1.9.3")
  assert.equal(describes, 1, "a successful handshake is cached")
  assert.ok(compatible(described.data, contract))
})

test("connect: a provider loaded later is picked up; one that goes away degrades again", async () => {
  const contract = demo()
  const providers = new Map()
  const connection = connect(fakeRpc(providers), contract)
  assert.ok(isUnavailable(await connection.call("item.get", { id: "1" })))
  providers.set("demo", { describe: describeHandler(contract), "item.get": async () => "found" })
  assert.deepEqual(await connection.call("item.get", { id: "1" }), ok("found"))
  providers.delete("demo")
  assert.ok(isUnavailable(await connection.call("item.get", { id: "1" })))
})
