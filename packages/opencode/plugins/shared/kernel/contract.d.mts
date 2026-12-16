import type { Envelope, Ok, Refused, Unavailable } from "./envelope.mjs"

/** A JSON schema as plain data; structurally compatible with Effect's `JsonSchema.JsonSchema`. */
export type JsonSchema = { [key: string]: unknown }
export type ObjectJsonSchema = JsonSchema & { readonly type: "object" }

export interface SchemaKit {
  string(extra?: JsonSchema): JsonSchema
  text(extra?: JsonSchema): JsonSchema
  integer(extra?: JsonSchema): JsonSchema
  number(extra?: JsonSchema): JsonSchema
  boolean(): JsonSchema
  literal(value: unknown): JsonSchema
  oneOf(values: readonly unknown[]): JsonSchema
  array(items: JsonSchema, extra?: JsonSchema): JsonSchema
  record(values: JsonSchema): ObjectJsonSchema
  any(): ObjectJsonSchema
  object(properties: Record<string, JsonSchema>, required?: readonly string[], extra?: JsonSchema): ObjectJsonSchema
}
export declare const schema: SchemaKit
export declare const DESCRIBE: "describe"

export interface MethodSchemas {
  readonly input: JsonSchema
  readonly output: JsonSchema
  // Typed error maps are accepted at runtime (names under `rpc.` are refused) but kept out
  // of this type: the SDK types reserve the whole `rpc.*` key space on them.
}
export type MethodFactory = (kit: SchemaKit) => MethodSchemas
export type EventFactory = (kit: SchemaKit) => ObjectJsonSchema

export interface ContractDescription {
  readonly id: string
  readonly version: string
  readonly capabilities: readonly string[]
}

/** Shape-compatible with `Rpc.PortableDefinition`; `version`/`capabilities` are non-enumerable. */
export interface Contract<M extends string = string, E extends string = string, I extends string = string> {
  readonly id: I
  readonly version: string
  readonly capabilities: readonly M[]
  readonly methods: { readonly [K in M | "describe"]: MethodSchemas }
  readonly events: { readonly [K in E]: { readonly schema: ObjectJsonSchema } }
}

export declare function defineContract<
  const I extends string,
  const M extends Record<string, MethodFactory>,
  const E extends Record<string, EventFactory> = {},
>(spec: { id: I; version: string; methods: M; events?: E }): Contract<keyof M & string, keyof E & string, I>

export declare function describeContract(contract: Contract<string, string, string>): ContractDescription
export declare function describeHandler(contract: Contract): (input?: unknown) => Promise<ContractDescription>
export declare function compatible(described: unknown, contract: Contract): boolean

export type RpcApiLike = (definition: any) => Record<string, any>

export interface Connection<M extends string> {
  describe(): Promise<Ok<ContractDescription> | Unavailable>
  call(method: M | "describe", input?: unknown, options?: unknown): Promise<Envelope<unknown>>
  readonly methods: { readonly [K in M | "describe"]: (input?: unknown, options?: unknown) => Promise<Envelope<unknown>> }
}
export declare function connect<M extends string>(rpcApi: RpcApiLike | undefined, contract: Contract<M>): Connection<M>

export type { Envelope, Ok, Refused, Unavailable }
