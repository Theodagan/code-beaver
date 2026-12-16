import { createReviewSourceAdapter } from "../src/modules/reviews/adapters/driven/review-source.adapter"
// The opencode plugin against the real Code Beaver daemon (Rust): daemon-backed storage, the
// companion-mode formula and lifecycle, and an Orca review claimed and run in an opencode session.
// Needs the daemon binary: CODE_BEAVER_BIN, or a build of this repository (cargo build).
// Runs on the real clock (the daemon does), unlike the *-v2 TUI suites.
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  DaemonClient,
  companionStatus,
  createCheckoutStore,
  createCompanion,
  createDaemonStorage,
  parseModelRef,
  type CompanionSession,
} from "../src/main/daemon.ts"
import { checkoutContext } from "../src/modules/findings/adapters/driven/checkout-resolver.adapter.ts"
import type { ChatPrompt, ChatSession } from "../src/modules/reviews/api.ts"
import { createExplainerService } from "../src/modules/presentations/api"
import { createExplainerFiles } from "../src/modules/presentations/adapters/driven/explainer-files.adapter"
import { draft } from "./helpers-v2"

const repo = path.resolve(import.meta.dir, "../../../../..")
const binary = process.env.CODE_BEAVER_BIN ?? path.join(repo, "target", "debug", "code-beaver")
// Unix socket paths are short: keep the daemon's home under /tmp.
const home = mkdtempSync("/tmp/cbo-")
const env = {
  ...process.env,
  CODE_BEAVER_HOME: home,
  CODE_BEAVER_SOCKET: path.join(home, "d.sock"),
  CODE_BEAVER_IDLE_SECONDS: "60",
}
let checkoutDir = ""

const until = async (check: () => boolean | Promise<boolean>, what: string, ms = 3000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await check()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`timed out: ${what}`)
}

function client() {
  process.env.CODE_BEAVER_HOME = env.CODE_BEAVER_HOME
  process.env.CODE_BEAVER_SOCKET = env.CODE_BEAVER_SOCKET
  return new DaemonClient(binary)
}

beforeAll(() => {
  if (!existsSync(binary)) throw new Error(`daemon binary missing at ${binary}; run cargo build`)
  const dir = mkdtempSync(path.join(os.tmpdir(), "cbo-repo-"))
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "ignore" })
  git("init", "-q", "-b", "main")
  git("config", "user.email", "t@example.com")
  git("config", "user.name", "tester")
  mkdirSync(path.join(dir, "src"))
  writeFileSync(path.join(dir, "src/app.ts"), "export const a = 1\n")
  git("add", ".")
  git("commit", "-qm", "init")
  checkoutDir = execFileSync("pwd", ["-P"], { cwd: dir }).toString().trim()
})

afterAll(() => {
  try {
    execFileSync(binary, ["stop"], { env })
  } catch {
    /* already stopped */
  }
  rmSync(home, { recursive: true, force: true })
  if (checkoutDir) rmSync(checkoutDir, { recursive: true, force: true })
})

describe("companion mode formula", () => {
  const dir = "/work/repo"
  const orca = { host: "orca", workspaces: ["/work/repo"], version: "1.4.272" }
  test("every input combination", () => {
    for (const connected of [false, true])
      for (const processInOrca of [false, true])
        for (const hosts of [[], [orca], [{ ...orca, workspaces: ["/elsewhere"] }]]) {
          const status = companionStatus({ connected, processInOrca, directory: dir, hosts })
          const registered = hosts.some((h) => h.workspaces.includes(dir))
          const expected = connected && hosts.length > 0 && (processInOrca || registered)
          expect(status.companion).toBe(expected)
          if (!connected) expect(status.reason).toBe("daemon-unavailable")
          else if (!hosts.length) expect(status.reason).toBe("orca-plugin-not-enabled")
          else if (!expected) expect(status.reason).toBe("not-in-orca")
        }
  })
  test("a workspace registered as a parent folder covers the checkout", () => {
    expect(
      companionStatus({ connected: true, processInOrca: false, directory: "/work/repo/sub", hosts: [orca] }).companion,
    ).toBe(true)
  })
  test("model references", () => {
    expect(parseModelRef("")).toBeUndefined()
    expect(parseModelRef("anthropic/claude-sonnet#high")).toEqual({
      providerID: "anthropic",
      modelID: "claude-sonnet",
      variant: "high",
    })
    expect(() => parseModelRef("sonnet")).toThrow(/provider\/model/)
  })
})

describe("daemon-backed storage", () => {
  test("server-native explainers and the Orca daemon share the same finding and output records", async () => {
    const daemon = client()
    await daemon.connect()
    try {
      const store = createCheckoutStore(
        createDaemonStorage(daemon, { get: async () => undefined, set: async () => {}, remove: async () => {} }),
      )
      const checkout = await checkoutContext(checkoutDir)
      const at = Date.now()
      const publication = await store.appendReview(checkout, {
        id: "review-native-explainer",
        checkoutId: checkout.checkoutId,
        sourceSessionId: "native-test",
        scope: { mode: "snapshot", base: "HEAD" },
        sourceFingerprint: "native-explainer-fixture",
        capturedPatch: "",
        changedFiles: [],
        createdAt: at,
        expiresAt: at + 86400000,
        summary: { statement: "Native server explanation" },
        findings: [{ ...draft, file: "src/app.ts", line: 1 }],
      })
      const findingId = publication.ids[0]!
      await store.mutate(checkout, undefined, (state) => {
        state.settings.explainerOutputs = ["html", "markdown", "excalidraw"]
      })
      const service = createExplainerService({
        store,
        checkouts: { resolve: checkoutContext },
        files: createExplainerFiles(),
        source: createReviewSourceAdapter(),
      })
      const spec = {
        summary: "Published by the native OpenCode server",
        frames: [{ file: "src/app.ts", line: 1, role: "entry", title: "Real source" }],
      }
      const requestID = /Explain request ID: ([^\n]+)/.exec(await service.brief(checkoutDir, findingId))![1]!
      await service.publish(checkoutDir, findingId, spec, "Sherlock", requestID)
      const finding = await daemon.call<{
        id: string
        explainer?: { spec: { summary: string }; outputs: Record<string, string>; frames: { code: string[] }[] }
      }>("finding.get", { directory: checkoutDir, findingId })
      expect(finding.explainer!.spec.summary).toBe(spec.summary)
      expect(Object.keys(finding.explainer!.outputs).sort()).toEqual(["excalidraw", "html", "markdown"])
      expect(finding.explainer!.frames[0]!.code).toContain("export const a = 1")
      await daemon.call("finding.explainPublish", {
        directory: checkoutDir,
        findingId,
        spec: { ...spec, summary: "Updated by Orca's daemon" },
        actor: "orca",
      })
      expect((await store.get(checkout)).findings.find((f) => f.id === findingId)!.explainer!.spec.summary).toBe(
        "Updated by Orca's daemon",
      )
    } finally {
      daemon.close()
    }
  })
  test("the plugin's store and the daemon read each other's writes, compare-and-swap", async () => {
    const daemon = client()
    await daemon.connect()
    const fallback = new Map<string, unknown>()
    const storage = createDaemonStorage(daemon, {
      get: async (k) => fallback.get(k),
      set: async (k, v) => void fallback.set(k, v),
      remove: async (k) => void fallback.delete(k),
    })
    const store = createCheckoutStore(storage)
    const checkout = await checkoutContext(checkoutDir)
    await store.mutate(checkout, undefined, (state) => {
      state.settings.reviewDissolveDays = 9
    })
    // The Rust daemon sees the plugin's write...
    const seen = await daemon.call<{ settings: { reviewDissolveDays?: number }; revision: number }>("state.get", {
      directory: checkoutDir,
    })
    expect(seen.settings.reviewDissolveDays).toBe(9)
    // ...and reading it again does not rewrite it (no ping-pong between the two rule sets).
    const again = await daemon.call<{ revision: number }>("state.get", { directory: checkoutDir })
    expect(again.revision).toBe(seen.revision)
    // A write by the daemon is read by the plugin.
    await daemon.call("settings.update", { directory: checkoutDir, findingRetentionDays: 20 })
    expect((await store.get(checkout)).settings.findingRetentionDays).toBe(20)
    // Another writer lands while the plugin is computing its update: the write is refused, as
    // any stale write, and the other writer's change survives.
    await expect(
      store.mutate(checkout, undefined, async (state) => {
        await daemon.call("settings.update", { directory: checkoutDir, reviewDissolveDays: 8 })
        state.settings.reviewDissolveDays = 7
      }),
    ).rejects.toThrow(/Findings changed; refresh and try again/)
    expect((await store.get(checkout)).settings.reviewDissolveDays).toBe(8)
    // Keys that are not checkout documents stay in opencode's own storage.
    await storage.set("presentation:x", { a: 1 })
    expect(fallback.get("presentation:x")).toEqual({ a: 1 })
    daemon.close()
  })
})

describe("companion: reviews started from Orca", () => {
  test("claims, runs in a new session, adopts the request, queues the plugin's own prompt", async () => {
    const daemon = client()
    await daemon.connect()
    const orcaHost = client()
    await orcaHost.connect()
    const checkout = await checkoutContext(checkoutDir)
    const storage = createDaemonStorage(daemon, {
      get: async () => undefined,
      set: async () => undefined,
      remove: async () => undefined,
    })
    const store = createCheckoutStore(storage)
    const prompts: ChatPrompt[] = []
    const created: { title: string; agent: string }[] = []
    const chat = {
      prompt: async (input: ChatPrompt) => void prompts.push(input),
      switchAgent: async () => undefined,
      switchModel: async () => undefined,
    } as unknown as ChatSession
    const sessions: CompanionSession[] = [{ id: "ses_old", title: "Earlier chat", busy: false }]
    let changed = 0
    const companion = createCompanion({
      daemon,
      checkout: () => checkoutContext(checkoutDir),
      store,
      chat,
      version: "test",
      processInOrca: false,
      graceMs: 150,
      changed: () => void (changed += 1),
      host: {
        createSession: async (input) => {
          created.push(input)
          return "ses_new"
        },
        listSessions: async () => sessions,
        agents: async () => ["build", "Sherlock"],
      },
    })
    await companion.start()
    expect(companion.status()).toMatchObject({ companion: false, reason: "orca-plugin-not-enabled" })
    const listed = await daemon.call<{ hosts: { host: string; sessions: CompanionSession[]; companion: boolean }[] }>(
      "hosts.list",
    )
    expect(listed.hosts.find((h) => h.host === "opencode")?.sessions[0]?.id).toBe("ses_old")

    // Orca's worker registers this checkout as a workspace: companion mode turns on.
    await orcaHost.call("host.register", { host: "orca", version: "1.4.272", workspaces: [checkoutDir] })
    await until(() => companion.status().companion, "companion mode on")

    // Orca starts a review for opencode: queued, claimed, launched in a new session.
    const started = await orcaHost.call<{ request: { id: string; status: string } }>("review.start", {
      directory: checkoutDir,
      sessionId: "orca:w1",
      actionId: "a1",
      scope: "uncommitted",
      host: "opencode",
      agent: "Sherlock",
      name: "from orca",
      instructions: "look at app.ts",
    })
    expect(started.request.status).toBe("queued")
    await until(() => prompts.length === 1, "reviewer prompt queued")
    expect(created).toEqual([
      { title: "Review · from orca", agent: "Sherlock", model: undefined, directory: checkoutDir },
    ])
    expect(prompts[0]!.sessionID).toBe("ses_new")
    expect(prompts[0]!.text).toContain(`Code Beaver request ID: ${started.request.id}`)
    expect(prompts[0]!.text).toContain("look at app.ts")
    // The request now belongs to that session, so the plugin's review tools accept it.
    const request = (await store.get(checkout)).reviewRequests.find((r) => r.id === started.request.id) as Record<
      string,
      unknown
    >
    expect(request.sessionId).toBe("ses_new")
    expect(request.requestedBy).toBe("orca:w1")
    expect(request.status).toBe("running")
    expect(request.hostSessionId).toBe("ses_new")

    // Into an existing session, chosen in Orca.
    const second = await orcaHost.call<{ request: { id: string } }>("review.start", {
      directory: checkoutDir,
      sessionId: "orca:w2",
      actionId: "a2",
      scope: "uncommitted",
      host: "opencode",
      intoSession: "ses_old",
    })
    await until(() => prompts.length === 2, "second prompt queued")
    expect(prompts[1]!.sessionID).toBe("ses_old")
    expect(created.length).toBe(1)
    void second

    // A busy chosen session is refused once, never relaunched.
    sessions[0]!.busy = true
    const third = await orcaHost.call<{ request: { id: string } }>("review.start", {
      directory: checkoutDir,
      sessionId: "orca:w3",
      actionId: "a3",
      scope: "uncommitted",
      host: "opencode",
      intoSession: "ses_old",
    })
    await until(async () => {
      const state = await daemon.call<{ requests: { id: string; message: string }[] }>("state.get", {
        directory: checkoutDir,
      })
      return /busy/.test(state.requests.find((r) => r.id === third.request.id)?.message ?? "")
    }, "busy session reported")
    expect(prompts.length).toBe(2)

    // Orca's plugin disabled (its connection closes): companion mode ends after the grace period.
    orcaHost.close()
    await new Promise((r) => setTimeout(r, 60))
    expect(companion.status().companion).toBe(true)
    await until(() => !companion.status().companion, "companion mode off after grace")
    expect(companion.status().reason).toBe("orca-plugin-not-enabled")
    expect(changed).toBeGreaterThan(0)

    // A review queued while no companion serves it is refused at the start...
    const orcaAgain = client()
    await orcaAgain.connect()
    await orcaAgain.call("host.register", { host: "orca", version: "1.4.272", workspaces: [checkoutDir] })
    await until(() => companion.status().companion, "companion mode back on")
    companion.dispose()
    daemon.close()
    orcaAgain.close()
  })

  test("a companion that connects later catches up with pending reviews", async () => {
    const orcaHost = client()
    await orcaHost.connect()
    await orcaHost.call("host.register", { host: "orca", version: "1.4.272", workspaces: [checkoutDir] })
    // A first opencode instance takes the queue's reviews then goes away mid-flight.
    const early = client()
    await early.connect()
    await early.call("host.register", { host: "opencode", companion: true, directories: [checkoutDir] })
    const queued = await orcaHost.call<{ request: { id: string; status: string } }>("review.start", {
      directory: checkoutDir,
      sessionId: "orca:w9",
      actionId: "late1",
      scope: "uncommitted",
      host: "opencode",
    })
    expect(queued.request.status).toBe("queued")
    early.close()

    const daemon = client()
    await daemon.connect()
    const prompts: ChatPrompt[] = []
    const companion = createCompanion({
      daemon,
      checkout: () => checkoutContext(checkoutDir),
      store: createCheckoutStore(
        createDaemonStorage(daemon, {
          get: async () => undefined,
          set: async () => undefined,
          remove: async () => undefined,
        }),
      ),
      chat: {
        prompt: async (p: ChatPrompt) => void prompts.push(p),
        switchAgent: async () => undefined,
        switchModel: async () => undefined,
      } as unknown as ChatSession,
      version: "test",
      processInOrca: false,
      host: { createSession: async () => "ses_late", listSessions: async () => [], agents: async () => ["Sherlock"] },
    })
    await companion.start()
    await until(() => prompts.some((p) => p.text.includes(queued.request.id)), "pending review claimed on arrival")
    companion.dispose()
    daemon.close()
    orcaHost.close()
  })
})
