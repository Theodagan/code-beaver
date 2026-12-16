// Port contract tests (Spex pattern): one `contract(make)` per driven port, run
// against the production adapter and against the in-memory double, so application
// tests written on the double keep meaning something.
import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { runGit } from "../src/adapters/driven/git/git"
import type { RefCatalog } from "../src/modules/reviews/api"
import { createRefCatalog } from "../src/modules/reviews/adapters/driven/ref-catalog.adapter"
import { MAX_RETENTION_MS, type CheckoutContext, type ReviewStore } from "../src/modules/findings/api"
import { createCheckoutStore } from "../src/modules/findings/adapters/driven/checkout-store.adapter"
import type { ChatSession } from "../src/modules/reviews/api"
import { createChatSession } from "../src/modules/reviews/adapters/driven/chat-session.adapter"
import type { ReviewPublication, ReviewRequest } from "../src/contracts/review"
import { memoryChatSession, memoryRefCatalog, memoryReviewStore } from "./fakes-v2"
import { draft, fakeHost, MemoryStorage } from "./helpers-v2"

const checkout: CheckoutContext = { checkoutId: "b".repeat(64), canonicalDirectory: "/work/contract" }
const other: CheckoutContext = { checkoutId: "c".repeat(64), canonicalDirectory: "/work/other" }
const at = 1_000

const publication = (id: string): ReviewPublication => ({
  id,
  checkoutId: checkout.checkoutId,
  sourceSessionId: "parent",
  scope: { mode: "working-tree", base: "HEAD" },
  sourceFingerprint: `fingerprint-${id}`,
  capturedPatch: "",
  changedFiles: ["file.txt"],
  createdAt: at,
  expiresAt: at + MAX_RETENTION_MS,
  summary: { statement: "Review" },
  findings: [{ ...draft }],
})

const request = (id: string, sessionId = "parent"): ReviewRequest => ({
  id,
  sessionId,
  scope: "conversation",
  createdAt: at,
  status: "uncertain",
  message: "reserved",
})

async function reviewStoreContract(make: () => ReviewStore) {
  const store = make()
  const initial = await store.get(checkout)
  expect(initial).toMatchObject({ checkoutId: checkout.checkoutId, revision: 0, findings: [], reviews: [] })

  // An unchanged mutation does not bump the revision; a change does, and stale writers fail.
  expect((await store.mutate(checkout, 0, () => "noop")).state.revision).toBe(0)
  const changed = await store.mutate(checkout, 0, (state) => {
    state.settings.base = "main"
    return "set"
  })
  expect(changed).toMatchObject({ result: "set", state: { revision: 1 } })
  await expect(store.mutate(checkout, 0, () => undefined)).rejects.toThrow("refresh")
  expect((await store.get(checkout)).settings.base).toBe("main")
  expect((await store.get(other)).settings.base).toBeUndefined()

  // Publications get stable checkout-scoped IDs and replay idempotently.
  const first = await store.appendReview(checkout, publication("review-a"))
  expect(first.ids).toEqual(["CB-0001"])
  expect((await store.appendReview(checkout, publication("review-a"))).ids).toEqual(["CB-0001"])
  const again = await store.appendReview(checkout, publication("review-b"))
  expect(again.ids).toEqual(["CB-0001"])
  expect(again.state.findings).toHaveLength(1)
  await expect(store.appendReview(other, publication("review-c"))).rejects.toThrow("another checkout")

  // Requests reserve only while uncertain, once per active session.
  await expect(store.reserveReviewRequest(checkout, { ...request("r0"), status: "queued" })).rejects.toThrow(
    "uncertain",
  )
  expect((await store.reserveReviewRequest(checkout, request("r1"))).created).toBe(true)
  const duplicate = await store.reserveReviewRequest(checkout, request("r2"))
  expect(duplicate).toMatchObject({ created: false, request: { id: "r1" } })
  const updated = await store.updateReviewRequest(checkout, "r1", (saved) => {
    saved.status = "cancelled"
  })
  expect(updated.reviewRequests.find((item) => item.id === "r1")?.status).toBe("cancelled")
  await expect(store.updateReviewRequest(checkout, "missing", () => undefined)).rejects.toThrow("unavailable")

  // Purge needs confirmation, empties the checkout and advances the reset epoch.
  await expect(store.purge(checkout, false)).rejects.toThrow("confirmation")
  await store.purge(checkout, true)
  const purged = await store.get(checkout)
  expect(purged).toMatchObject({ revision: 0, findings: [], reviews: [], epoch: 1 })
}

async function chatSessionContract(make: () => ChatSession) {
  const chat = make()
  // Reviews and dispatches run in the user's session: the port cannot create sessions.
  expect("create" in chat).toBe(false)
  expect(await chat.get({ sessionID: "parent" })).toMatchObject({ id: "parent" })
  await chat.switchAgent({ sessionID: "parent", agent: "plan" })
  expect((await chat.get({ sessionID: "parent" })).agent).toBe("plan")
  await chat.prompt({ sessionID: "parent", id: "msg_1", delivery: "queue", text: "Review" })
  await chat.synthetic({ sessionID: "parent", text: "Code Beaver: queued" })
  // get/interrupt/wait remain for stopping retired legacy children.
  await chat.interrupt({ sessionID: "parent", resume: false })
  await chat.wait({ sessionID: "parent" })
  expect((await chat.get({ sessionID: "parent" })).outcome).toBe("interrupted")
  // A missing session rejects in the host's shape.
  for (const call of [
    () => chat.get({ sessionID: "ses_missing" }),
    () => chat.prompt({ sessionID: "ses_missing", id: "msg_2", delivery: "queue", text: "x" }),
  ]) {
    const error = (await call().catch((cause) => cause)) as { status?: number; type?: string }
    expect(error.status === 404 || error.type === "session.not_found").toBe(true)
  }
}

async function refCatalogContract(make: () => Promise<{ catalog: RefCatalog; directory: string; missing: string }>) {
  const { catalog, directory, missing } = await make()
  const refs = await catalog.list(directory)
  for (const ref of refs) {
    expect(["local", "remote", "tag"]).toContain(ref.kind)
    expect(ref.sha).toMatch(/^[0-9a-f]{40}$/)
  }
  expect(refs.map((ref) => `${ref.kind}:${ref.name}`).sort()).toEqual([
    "local:feature",
    "local:main",
    "remote:origin/main",
    "tag:v1",
  ])
  // The remote HEAD symref flags its target and is not listed itself.
  expect(refs.filter((ref) => ref.default).map((ref) => ref.name)).toEqual(["origin/main"])
  // Annotated tags resolve to their commit.
  expect(refs.find((ref) => ref.name === "v1")!.sha).toBe(refs.find((ref) => ref.name === "main")!.sha)
  await expect(catalog.list(missing)).rejects.toThrow()
}

async function temporary(work: (directory: string) => Promise<void>) {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "code-beaver-port-")))
  try {
    await work(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

describe("ReviewStore port contract", () => {
  test("checkout-store adapter", async () => {
    await reviewStoreContract(() => createCheckoutStore(new MemoryStorage(), () => at))
  })
  test("in-memory double", async () => {
    await reviewStoreContract(() => memoryReviewStore())
  })
})

describe("ChatSession port contract", () => {
  test("host session adapter", async () => {
    const fixture = fakeHost()
    // The fake host's prompt does not check existence; the real host rejects missing sessions.
    const session = fixture.host.session as unknown as Record<string, any>
    const prompt = session.prompt
    session.prompt = async (input: { sessionID: string }) => {
      if (!fixture.sessions.has(input.sessionID)) throw Object.assign(new Error("missing"), { status: 404 })
      return prompt(input)
    }
    await chatSessionContract(() => createChatSession(fixture.host))
    expect(fixture.created).toEqual([])
  })
  test("in-memory double", async () => {
    await chatSessionContract(() => memoryChatSession([{ id: "parent", location: { directory: "/work" } }]).chat)
  })
})

describe("RefCatalog port contract", () => {
  test("git for-each-ref adapter", async () => {
    await temporary(async (directory) => {
      const git = async (...args: string[]) => {
        const result = await runGit(directory, args)
        if (result.code !== 0) throw new Error(`git ${args.join(" ")} failed`)
        return result.stdout.trim()
      }
      await git("init", "-q")
      await git("symbolic-ref", "HEAD", "refs/heads/main")
      await git("config", "user.email", "fixture@example.invalid")
      await git("config", "user.name", "Fixture")
      await writeFile(path.join(directory, "file.txt"), "one\n")
      await git("add", "file.txt")
      await git("commit", "-q", "-m", "base")
      await git("branch", "feature")
      await git("tag", "-a", "v1", "-m", "release")
      await git("update-ref", "refs/remotes/origin/main", "HEAD")
      await git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
      const missing = path.join(directory, "not-a-repo")
      await mkdir(missing)
      await writeFile(path.join(missing, ".git"), "gitdir: /nonexistent\n")
      await refCatalogContract(async () => ({ catalog: createRefCatalog(), directory, missing }))
    })
  })
  test("in-memory double", async () => {
    const sha = "a".repeat(40)
    await refCatalogContract(async () => ({
      catalog: memoryRefCatalog({
        "/work": [
          { name: "feature", kind: "local", sha },
          { name: "main", kind: "local", sha },
          { name: "origin/main", kind: "remote", sha, default: true },
          { name: "v1", kind: "tag", sha },
        ],
      }),
      directory: "/work",
      missing: "/missing",
    }))
  })
})
