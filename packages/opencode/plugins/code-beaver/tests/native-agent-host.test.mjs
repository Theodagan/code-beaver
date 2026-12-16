// Opt-in: starts a temporary local OpenCode server, never a model turn or the user's service.
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { installAgents } from "../../../scripts/install-agents.mjs"

test(
  "OpenCode natively merges private JSON overrides with the public Markdown fleet",
  {
    skip: process.env.CB_AGENT_HOST_SMOKE !== "1",
  },
  async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), "code-beaver-native-agents-"))
    t.after(() => rm(root, { recursive: true, force: true }))
    const project = path.join(root, "project")
    await mkdir(project)
    await installAgents(path.join(root, "config/opencode/agents"))
    await writeFile(
      path.join(root, "config/opencode/opencode.json"),
      JSON.stringify({
        agents: {
          "Sherlock": {
            model: "test-provider/test-model",
            steps: 70,
            permissions: ["my_private_tool"].map((action) => ({
              action,
              resource: "*",
              effect: "allow",
            })),
          },
          "hound": { model: "test-provider/research" },
        },
      }),
    )
    await writeFile(
      path.join(project, "opencode.json"),
      JSON.stringify({
        agents: {
          "Sherlock": {
            steps: 81,
            permissions: [{ action: "code_beaver_review_publish", resource: "*", effect: "deny" }],
          },
          "debug": { system: "My private diagnostic instructions" },
        },
      }),
    )
    // Keep the real user's HOME intact, but isolate every OpenCode config/data location and
    // discard host-injected configuration overrides. No private config is read by this test.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith("OPENCODE_") && !key.startsWith("ORCA_")),
    )
    Object.assign(env, {
      XDG_CONFIG_HOME: path.join(root, "config"),
      XDG_DATA_HOME: path.join(root, "data"),
      XDG_CACHE_HOME: path.join(root, "cache"),
      XDG_STATE_HOME: path.join(root, "state"),
    })
    const result = spawnSync(process.env.CB_OPENCODE_BINARY || "opencode", ["debug", "agents", "--standalone"], {
      cwd: project,
      env,
      encoding: "utf8",
      timeout: 45000,
      maxBuffer: 2e6,
    })
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr)
    const agents = JSON.parse(result.stdout)
    assert.equal(agents.filter((agent) => ["Sherlock", "debug", "hound"].includes(agent.id)).length, 3)
    const sherlock = agents.find((agent) => agent.id === "Sherlock")
    assert.equal(sherlock.steps, 81)
    assert.equal(sherlock.model.providerID, "test-provider")
    assert.equal(sherlock.model.id, "test-model")
    assert.match(sherlock.system, /Read-first Explorer/)
    const matching = (action) => sherlock.permissions.filter((rule) => rule.action === action)
    assert.deepEqual(matching("my_private_tool").at(-1), { action: "my_private_tool", resource: "*", effect: "allow" })
    assert.equal(matching("code_beaver_review_publish").at(-1).effect, "deny")
    assert.ok(matching("code_beaver_review_publish").some((rule) => rule.effect === "allow"))
    assert.equal(agents.find((agent) => agent.id === "hound").model.id, "research")
    assert.equal(agents.find((agent) => agent.id === "debug").system, "My private diagnostic instructions")
  },
)
