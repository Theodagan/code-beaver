import { createReviewSourceAdapter } from "../src/modules/reviews/adapters/driven/review-source.adapter"
import { expect, test } from "bun:test"
import { mkdtemp, writeFile, readFile, mkdir, symlink, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { composeServer } from "../src/main/server"
import { withSettingsDefaults } from "../src/main/effective-store"
import { createExplainerService } from "../src/modules/presentations/application/explainer-service"
import { createExplainerFiles } from "../src/modules/presentations/adapters/driven/explainer-files.adapter"
import { parseExplainSpec } from "../src/modules/presentations/domain/explainer"
import { registerRpcHandlers } from "../src/hosts/opencode/rpc-handlers"
import { registerReviewTools } from "../src/hosts/opencode/register-tools"
import { applyAgentInstructions, loadAgentInstructions } from "../src/hosts/opencode/agent-instructions"
import { checkout, fakeHost, seed } from "./helpers-v2"

test("JSON defaults govern settings, roles, model restrictions and exports; overrides stay sparse", async () => {
  const f = fakeHost()
  const { store } = await seed(f.storage)
  const options = {
    planAgent: "Sherlock",
    taskAgent: "Sherlock",
    fixNowAgent: "Sherlock",
    reviewerId: "Sherlock",
    reportLanguage: "french" as const,
    display: { mascot: false, motion: false },
    dispatchModelProviders: ["chosen"],
    daemon: false as const,
    agentInstructions: { Sherlock: ["private-file"] },
  }
  const services = composeServer(f.host, () => 100, undefined, undefined, undefined, f.storage, options)
  const handlers = registerRpcHandlers(f.host, {
    ...services,
    assertSession: async () => checkout,
    changed: async () => {},
  } as never)
  const effective = await (handlers["settings.get"] as any)({ sessionID: "parent" })
  expect(effective.roles).toEqual({ plan: "Sherlock", task: "Sherlock", fixNow: "Sherlock", reviewer: "Sherlock" })
  expect(effective.settings).toMatchObject({
    reportLanguage: "french",
    display: { mascot: false, motion: false },
    dispatchModelProviders: ["chosen"],
  })
  expect(effective.settings).not.toHaveProperty("agentInstructions")
  expect(effective.settings).not.toHaveProperty("daemon")
  expect((await store.get(checkout)).settings).toEqual({})
  let providers: unknown
  const { dispatchModels } = await import("../src/modules/dispatch/application/queries/model-catalog")
  await dispatchModels(
    {
      store: withSettingsDefaults(store, options),
      catalog: {
        list: async (filter) => {
          providers = filter
          return []
        },
        providers: async () => [],
      },
    },
    checkout,
  )
  expect(providers).toEqual(["chosen"])
  const revision = (await store.get(checkout)).revision
  await services.findings.updateSettings(checkout, revision, { base: "", display: { mascot: true } })
  expect((await services.findings.get(checkout)).settings.display).toEqual({ mascot: true, motion: false })
  expect((await store.get(checkout)).settings).toEqual({ display: { mascot: true } })
  // Export's language comes from the same get() projection, without touching disk.
  const { createReportExportService } = await import("../src/modules/presentations/application/report-export-service")
  let markdown = ""
  const reports = createReportExportService(
    {
      store: withSettingsDefaults(store, options),
      reports: {
        write: async (input) => {
          markdown = input.markdown
          return "report.md"
        },
      },
    },
    () => 100,
  )
  const exported = await reports.export(checkout, { reviewId: "review-1" })
  expect(exported.language).toBe("french")
  expect(markdown).toContain("##")
})

const spec = {
  summary: "The request reaches a failing condition. <script>alert('x')</script>",
  frames: [{ file: "src/app.ts", line: 2, role: "failure", title: "The failure", note: "Real source" }],
  flow: {
    nodes: [
      { id: "entry", label: "Request arrives", kind: "start" },
      { id: "fail", label: "Condition fails", kind: "failure" },
    ],
    edges: [{ from: "entry", to: "fail", label: "checks" }],
  },
  sequence: [{ from: "Client", to: "Server", message: "Request" }],
  fix: { summary: "Change the condition", code: "return true", language: "typescript" },
  reproduce: ["Send a request"],
}

test("standalone server publishes every native output from actual source and retains the explainer", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "cb-native-explain-"))
  try {
    await mkdir(path.join(directory, "src"))
    await writeFile(
      path.join(directory, "src/app.ts"),
      "export function app() {\n  throw new Error('real source')\n}\n",
    )
    const f = fakeHost(directory)
    const { store, context } = await seed(f.storage, directory)
    await store.mutate(context, undefined, (state) => {
      state.settings.explainerOutputs = ["html", "excalidraw", "markdown"]
    })
    const service = createExplainerService(
      {
        store,
        checkouts: { resolve: async () => context },
        files: createExplainerFiles(),
        source: createReviewSourceAdapter(),
      },
      () => 100,
    )
    const brief = await service.brief(directory, "CB-0001")
    expect(brief).toContain("code-beaver-explain")
    const requestID = /Explain request ID: ([^\n]+)/.exec(brief)![1]!
    const before = (await store.get(context)).findings[0]!
    const result = await service.publish(directory, "CB-0001", spec, "Sherlock", requestID)
    expect(Object.keys(result.outputs).sort()).toEqual(["excalidraw", "html", "markdown"])
    const html = await readFile(path.join(directory, result.outputs.html!), "utf8")
    expect(html).toContain("real source")
    expect(html).toContain("&lt;script&gt;")
    expect(html).not.toContain("<script>")
    expect(html).toContain('aria-label="Flowchart"')
    expect(html).toContain('aria-label="Sequence diagram"')
    const md = await readFile(path.join(directory, result.outputs.markdown!), "utf8")
    expect(md).toContain("flowchart TD")
    expect(md).toContain("sequenceDiagram")
    const board = JSON.parse(await readFile(path.join(directory, result.outputs.excalidraw!), "utf8"))
    expect(board.type).toBe("excalidraw")
    expect(board.elements.some((e: any) => e.type === "arrow")).toBe(true)
    const after = (await store.get(context)).findings[0]!
    expect(after.explainer?.frames[0]!.code.join("\n")).toContain("real source")
    expect(after.state).toBe(before.state)
    expect(after.version).toBe(before.version)
    const tools: any[] = []
    await registerReviewTools(
      {
        location: { directory },
        tool: { transform: async (fn: any) => fn({ add: (t: any) => tools.push(t) }) },
      } as never,
      { explainer: service, assertSession: async () => context, changed: async () => {} } as never,
    )
    expect(tools.some((t) => t.name === "code_beaver_explain_publish")).toBe(true)
    const prepared = await tools
      .find((t) => t.name === "code_beaver_explain_prepare")
      .execute({ findingId: "CB-0001" }, { sessionID: "parent", agent: "Sherlock" })
    const freshRequestID = /Explain request ID: ([^\n]+)/.exec(prepared.content)![1]!
    const published = await tools
      .find((t) => t.name === "code_beaver_explain_publish")
      .execute({ requestID: freshRequestID, findingId: "CB-0001", spec }, { sessionID: "parent", agent: "Sherlock" })
    expect(published.content).toContain("Explainer published for CB-0001")
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("native renderer rejects bad specs, missing lines, traversal and source/output symlinks", async () => {
  expect(() => parseExplainSpec({ ...spec, extra: "unknown" })).toThrow("Unknown")
  expect(() => parseExplainSpec({ ...spec, frames: [{ ...spec.frames[0], endLine: 42 }] })).toThrow("40")
  expect(() =>
    parseExplainSpec({ ...spec, flow: { nodes: spec.flow.nodes, edges: [{ from: "entry", to: "missing" }] } }),
  ).toThrow("unknown nodes")
  const directory = await mkdtemp(path.join(os.tmpdir(), "cb-explain-paths-"))
  try {
    await writeFile(path.join(directory, "source.ts"), "real\n")
    await symlink(path.join(directory, "source.ts"), path.join(directory, "link.ts"))
    const files = createExplainerFiles()
    await expect(files.read(directory, "../source.ts")).rejects.toThrow("relative")
    await expect(files.read(directory, "link.ts")).rejects.toThrow()
    await symlink(directory, path.join(directory, ".code-beaver"))
    await expect(files.write(directory, "CB-0001.html", "content")).rejects.toThrow("real directories")
    const { store, context } = await seed(fakeHost(directory).storage, directory)
    const service = createExplainerService({
      store,
      checkouts: { resolve: async () => context },
      files,
      source: createReviewSourceAdapter(),
    })
    const requestID = /Explain request ID: ([^\n]+)/.exec(await service.brief(directory, "CB-0001"))![1]!
    await expect(
      service.publish(
        directory,
        "CB-0001",
        { ...spec, frames: [{ ...spec.frames[0], file: "source.ts", line: 2 }] },
        "agent",
        requestID,
      ),
    ).rejects.toThrow("past the end")
    expect((await store.get(context)).findings[0]!.explainer).toBeUndefined()
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("private files append to an agent prompt without replacing native instructions or JSON permissions", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cb-private-instructions-"))
  try {
    await writeFile(path.join(root, "personal.md"), "Use my personal presentation workflow.")
    const loaded = await loadAgentInstructions({ Sherlock: ["personal.md"] }, root)
    const context = { agent: "Sherlock", system: [{ text: "Public capture-before-analysis rules" }] }
    applyAgentInstructions(context, loaded)
    expect(context.system.map((p) => p.text)).toEqual([
      "Public capture-before-analysis rules",
      "Use my personal presentation workflow.",
    ])
    const other = { agent: "build", system: [{ text: "Build prompt" }] }
    applyAgentInstructions(other, loaded)
    expect(other.system).toEqual([{ text: "Build prompt" }])
    await expect(loadAgentInstructions({ Sherlock: ["missing.md"] }, root)).rejects.toThrow()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
