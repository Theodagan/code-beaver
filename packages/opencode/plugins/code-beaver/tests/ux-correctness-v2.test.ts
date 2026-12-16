import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { surfaceFixture } from "./surface-fixtures-v2"
import { registerRpcHandlers } from "../src/hosts/opencode/rpc-handlers"
import { createFindingsService } from "../src/modules/findings/application/findings-service"
import { createMaintenanceService } from "../src/modules/maintenance/application/maintenance-service"
import { createCheckoutStore } from "../src/modules/findings/adapters/driven/checkout-store.adapter"
import { CHECKOUT_STORE_PREFIX, MAX_RETENTION_MS } from "../src/modules/findings/domain/checkout-state"
import { createCodeHistoryService } from "../src/modules/findings/application/code-history-service"

test("RPC admission resolves one pinned context instead of rebinding after its scope check", async () => {
  const f = await surfaceFixture()
  let resolutions = 0
  const handlers = registerRpcHandlers(
    {} as never,
    {
      findings: createFindingsService({ store: f.store }, f.now),
      assertSession: async () => (++resolutions === 1 ? f.checkout : { ...f.checkout, checkoutId: "b".repeat(64) }),
      changed: async () => {},
    } as never,
  )
  await handlers["finding.fixChoice"]({
    sessionID: "parent",
    expectedCheckoutId: f.checkout.checkoutId,
    expectedEpoch: 0,
    findingId: "CB-0001",
    expectedVersion: 1,
    choice: "steering",
  } as never)
  expect(resolutions).toBe(1)
  expect((await f.store.get(f.checkout)).findings[0].fixChoice).toBe("steering")
})

test("expected epoch is checked after a queued purge under the storage lock", async () => {
  const f = await surfaceFixture()
  let release!: () => void
  let admitted!: () => void
  const entered = new Promise<void>((resolve) => (admitted = resolve))
  const block = new Promise<void>((resolve) => (release = resolve))
  const first = f.store.mutate(f.checkout, undefined, async () => {
    admitted()
    await block
  })
  await entered
  const purge = f.store.purge(f.checkout, true)
  const stale = f.store.mutate({ ...f.checkout, expectedEpoch: 0 }, undefined, (state) => {
    state.settings.base = "wrong"
  })
  const rejected = stale.then(
    () => undefined,
    (cause: Error) => cause,
  )
  release()
  await Promise.all([first, purge, rejected])
  expect((await rejected)?.message).toContain("reset")
  expect((await f.store.get(f.checkout)).settings.base).toBeUndefined()
})

test("retention covers inactive branch namespaces, retries owned artifacts, and leaves legacy/foreign data alone", async () => {
  const f = await surfaceFixture()
  const now = () => MAX_RETENTION_MS + 200
  const store = createCheckoutStore(f.storage, now)
  const contexts = ["a", "b"].map((branch) => {
    const scopeRef = `refs/heads/${branch}`
    return {
      canonicalDirectory: f.checkout.canonicalDirectory,
      scopeRef,
      checkoutId: createHash("sha256").update(`${f.checkout.canonicalDirectory}\0${scopeRef}`).digest("hex"),
    }
  })
  const source = await f.store.get(f.checkout)
  for (const checkout of contexts)
    f.raw.set(`${CHECKOUT_STORE_PREFIX}${checkout.checkoutId}`, {
      ...structuredClone(source),
      ...checkout,
      artifacts: [{ root: `/owned/${checkout.scopeRef.at(-1)}`, requestId: "presentation", expiresAt: 150 }],
    })
  const legacyBefore = JSON.stringify(f.raw.get(`${CHECKOUT_STORE_PREFIX}${f.checkout.checkoutId}`))
  f.raw.set(`${CHECKOUT_STORE_PREFIX}foreign`, { ...structuredClone(source), canonicalDirectory: "/foreign" })
  const removed: string[] = []
  let fail = true
  const maintenance = createMaintenanceService(
    {
      store,
      storage: {
        ...f.storage,
        scan: async ({ prefix }) => ({
          entries: [...f.raw].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
        }),
      },
      sessions: f.sessions.chat,
      checkouts: { resolve: async () => contexts[1] },
      artifacts: {
        create: async () => "/unused",
        remove: async (root) => {
          if (root.endsWith("b") && fail) throw new Error("cleanup unavailable")
          removed.push(root)
        },
      },
    },
    now,
  )
  await maintenance.sweepNamespaces(contexts[0])
  expect((await store.get(contexts[0])).findings).toEqual([])
  const b = await store.get(contexts[1])
  expect(b.reviews).toEqual([])
  expect(b.artifacts).toHaveLength(1)
  expect(b.maintenanceError?.message).toContain("cleanup unavailable")
  expect(JSON.stringify(f.raw.get(`${CHECKOUT_STORE_PREFIX}${f.checkout.checkoutId}`))).toBe(legacyBefore)
  expect((f.raw.get(`${CHECKOUT_STORE_PREFIX}foreign`) as any).findings).toHaveLength(3)
  fail = false
  await maintenance.sweepNamespaces(contexts[1])
  expect((await store.get(contexts[1])).artifacts).toEqual([])
  expect((await store.get(contexts[1])).maintenanceError).toBeUndefined()
  expect(removed).toEqual(["/owned/a", "/owned/b"])
})

test("history invalidates on Git state and bounds transient-result lifetime", async () => {
  const f = await surfaceFixture()
  let git = "head-a:dirty"
  let time = 0
  let reads = 0
  const service = createCodeHistoryService(
    {
      store: f.store,
      history: {
        version: async () => git,
        read: async () => {
          reads++
          return { status: "unavailable", commits: [], note: git }
        },
      },
    },
    () => time,
  )
  await service.get(f.checkout, "CB-0001")
  await service.get(f.checkout, "CB-0001")
  expect(reads).toBe(1)
  git = "head-b:clean"
  expect((await service.get(f.checkout, "CB-0001")).note).toBe(git)
  expect(reads).toBe(2)
  time = 15_000
  await service.get(f.checkout, "CB-0001")
  expect(reads).toBe(3)
})
