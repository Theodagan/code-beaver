# Shared plugin kernel

Plain `.mjs`, with no `@opencode`, `@opentui`, Zod or Effect imports, so any plugin can depend on it and
none is locked to another. Modelled on Spex's kernel (`src/kernel/{contracts,capability}.ts`) and
`tests/guards/architecture.mjs`, and on `plugins/runway-strip`.

| File               | What it gives you                                                                                   |
| ------------------ | --------------------------------------------------------------------------------------------------- |
| `envelope.mjs`     | `ok(data)`, `refused(code, message)`, `unavailable(reason)`, `isEnvelope/isOk/isRefused/isUnavailable` |
| `contract.mjs`     | `defineContract`, `describeContract`, `describeHandler`, `compatible`, `connect`, `schema` kit       |
| `guard.mjs`        | `violationsFor`, `scanPlugin`, `moduleGraphErrors`, `importsFrom`, `locate` (test tooling)            |
| `*.d.mts`          | types for TypeScript consumers (method keys and the literal contract id survive inference)          |
| `tests/`           | `kernel.test.mjs` (envelopes, contracts, `connect`) and `architecture.test.mjs` (the guard)          |

Run with `npm run test:kernel` (also part of `npm run test:fixtures`).

## Envelopes

The only result shapes that cross a plugin boundary:

```js
{ status: "ok", data }                 // ok(data)
{ status: "refused", code, message }   // refused(code, message): understood and declined
{ status: "unavailable", reason }      // unavailable(reason): no compatible provider answered
```

## Contracts

```js
// plugins/<p>/contract/<p>.mjs (provider side; no SDK import)
import { defineContract } from "../../shared/kernel/contract.mjs"
export const thingsRpc = defineContract({
  id: "things",
  version: "1.0.0",
  methods: { "thing.get": (s) => ({ input: s.object({ id: s.text() }), output: s.any() }) },
  events: { "thing.changed": (s) => s.object({ id: s.text() }) },
})
```

- Each method and event is a JSON-schema **factory** receiving the `schema` kit, so no Zod/Effect object is ever
  shared between plugins.
- The result is a plain `{ id, methods, events }` object: exactly what `Rpc.define` (`@opencode/schema/rpc`, an
  identity plus reserved-name check) returns. The **host adapter** owns the SDK: it passes the definition to
  `ctx.rpc.register(...)`, `ctx.client.rpc(...)` or `ctx.rpc(...)` as is, or through `Rpc.define` if it wants the SDK's
  own check. The kernel already refuses `rpc.*` error names, a `describe` method and an `events` method.
- `version` (semver) and `capabilities` (the declared method names) are **non-enumerable**, so the host only sees keys
  it knows. Every contract also gets a `describe` method; providers answer it with `describeHandler(contract)`, which
  returns `{ id, version, capabilities }`.

```js
// consumer side (server: ctx.rpc; TUI: ctx.client.rpc)
import { connect } from "../../shared/kernel/contract.mjs"
const things = connect(ctx.rpc, thingsRpc)
const result = await things.methods["thing.get"]({ id: "1" }) // always an envelope
```

`connect` handshakes lazily with `describe`, caches a successful handshake, and resolves every call to an envelope:

- provider not loaded (`rpc.unavailable`, `rpc.method_not_found`, `404`), no RPC API, or a provider without
  `describe` → `unavailable(...)`; the handshake is retried on the next call, so a provider loaded later is picked up;
- provider on another **major** version (or another id) → `unavailable("... version mismatch ...")`;
- provider failure with a `type` → `refused(type, message)`; anything else → `refused("error", message)`.

A missing provider degrades; it never crashes the consumer.

## Plugin layout convention

```
plugins/<p>/contract/              public: contract definitions + types (the ONLY importable surface for other plugins)
plugins/<p>/architecture.mjs       the plugin's architecture as data: module graph, lib/ and plugin-root allowlists
plugins/<p>/src/modules/<m>/
  domain/                          pure rules and values
  application/{commands,queries}/  use cases; receive port interfaces, never infrastructure or host contexts
  ports/                           driven port interfaces the application needs
  adapters/driving/                callers into this module's application (when they map onto one module)
  adapters/driven/*.adapter.*      port implementations over host APIs, files, processes, lib/
  api.(ts|mjs)                     the only file other modules of the plugin may import
plugins/<p>/src/adapters/driven/   shared driven technology (e.g. a Git runner); implements no port, knows no module
plugins/<p>/src/contracts/         plugin-internal shared types
plugins/<p>/src/main/              composition root: wires driven adapters into ports
plugins/<p>/src/hosts/opencode/    server/TUI host adapters (with ui/ and main/, the only place @opencode/@opentui are allowed)
plugins/<p>/src/ui/                rendering; reaches the server only through contract/
```

## Guard rules (`guard.mjs`)

Own-module layers:

| From \ may import | domain | application | ports | api | driving | driven |
| ----------------- | :----: | :---------: | :---: | :-: | :-----: | :----: |
| domain            |   ✓    |             |       |     |         |        |
| application       |   ✓    |      ✓      |   ✓   |  ✓  |         |        |
| ports             |   ✓    |             |   ✓   |     |         |        |
| api               |   ✓    |      ✓      |   ✓   |     |         |        |
| adapters/driving  |   ✓    |      ✓      |   ✓   |     |    ✓    |        |
| adapters/driven   |   ✓    |             |   ✓   |     |         |   ✓    |

- Driving and driven never import each other; a `*.adapter.*` file under `adapters/driven/` must import one of its
  own module's ports.
- Another module is reachable only through its `api`, only along an edge of the declared module graph (checked
  acyclic). From `domain/` and `adapters/driven/` that import must be `import type`.
- Module layers may also import `src/contracts/` (types); driven adapters may import `src/adapters/driven/`.
  Modules never import `main/`, `hosts/`, `ui/` or `contract/`.
- `hosts/` may import `main/`, `ui/`, `contract/`, `src/contracts/`, and a module's `api` or `domain`.
  `ui/` may import only `ui/`, `contract/` and `src/contracts/`. `main/` may import anything in its plugin.
- `@opencode*` / `@opentui*` imports only under `src/hosts/`, `src/ui/`, `src/main/`.
- Leaving the plugin: only `plugins/<other>/contract/**`, `plugins/shared/{kernel,ui}/**`, and `lib/<file>` entries
  listed in the plugin's `lib` allowlist for that layer. Plugin-root legacy helpers need a `root` allowlist entry.
- Under `src/`, a source file outside the folders above, an unknown module layer, or an undeclared module fails.
- Not enforced (yet): Node built-ins in inner layers, other npm packages.

`tests/architecture.test.mjs` lists every plugin either as **strict** (its `architecture.mjs` is scanned) or as
**grandfathered** with a reason. Today only Code Beaver is strict.
