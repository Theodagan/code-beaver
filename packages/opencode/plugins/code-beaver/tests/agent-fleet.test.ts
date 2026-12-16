import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { Schema } from "effect"
import { ConfigAgent } from "@opencode/schema/config/agent"
import { PACKAGE_ROOT } from "../src/hosts/opencode/bundled"
import { applyReviewToolPermissions } from "../src/hosts/opencode/agent-permissions"

const directory = path.join(PACKAGE_ROOT, "agents")
const files = readdirSync(directory).filter((file) => file.endsWith(".md"))
const agents = files.map((file) => {
  const text = readFileSync(path.join(directory, file), "utf8")
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]+)$/.exec(text)!
  const { name, ...config } = Bun.YAML.parse(match[1]!) as Record<string, unknown>
  const definition = Schema.decodeUnknownSync(ConfigAgent.Info)({ ...config, system: match[2] })
  return { id: String(name), text, definition }
})

describe("public agent fleet", () => {
  test("ships Sherlock and only its retained direct helpers as valid native OpenCode agent definitions", () => {
    expect(agents.map((agent) => agent.id).sort()).toEqual(
      ["Sherlock", "debug", "hound"].sort(),
    )
    for (const agent of agents) {
      expect(files).toContain(`${agent.id}.md`)
      expect(agent.definition.model).toBeUndefined()
      expect(agent.definition.description).toBeTruthy()
      expect(agent.definition.system).toBeTruthy()
      expect(agent.text).not.toMatch(
        /\/Users\/|\/home\/[^*~]+\/|\/private\/var\/|opencode2-config-overlays|opencode-go\/|ollama\//,
      )
    }
  })

  test("Sherlock retains the investigation and publication contract without unrelated integrations", () => {
    const sherlock = agents.find((agent) => agent.id === "Sherlock")!
    expect(sherlock.definition.mode).toBe("primary")
    expect(sherlock.definition.steps).toBe(50)
    for (const action of ["code_beaver_review_capture", "code_beaver_review_publish", "code_beaver_explain_prepare", "code_beaver_explain_publish"]) {
      expect(sherlock.definition.permissions).toContainEqual({ action, resource: "*", effect: "allow" })
    }
    expect(sherlock.text).toContain("Sherlock owns every review, audit, diagnosis, and evaluative conclusion")
    expect(sherlock.text).toContain("scope: \"snapshot\"")
    expect(sherlock.text).toContain("Do not edit source or configuration")
    for (const agent of agents) {
      expect(agent.text).not.toMatch(/plannotator|omnara|runway[- ]strip|strip_show|session_recap/i)
    }
  })

  test("delegation targets resolve to the fleet or native explore, with no private IDs", () => {
    for (const agent of agents) {
      for (const rule of agent.definition.permissions ?? []) {
        if (rule.action !== "subagent" || rule.effect === "deny") continue
        expect(["explore", ...agents.map((entry) => entry.id)]).toContain(rule.resource)
      }
    }
  })

  test("automatic tool grants preserve bundled helper boundaries and private overrides", () => {
    const entries = agents.map(({ id, definition }) => ({
      id,
      permissions: structuredClone(definition.permissions ?? []),
    }))
    const original = structuredClone(entries)
    const helper = entries.find((agent) => agent.id === "debug")!
    helper.permissions.push({ action: "my_private_tool", resource: "*", effect: "allow" })
    original
      .find((agent) => agent.id === helper.id)!
      .permissions.push({ action: "my_private_tool", resource: "*", effect: "allow" })
    applyReviewToolPermissions({
      list: () => entries,
      update: (id, update) => update(entries.find((agent) => agent.id === id)!),
    })
    expect(entries).toEqual(original)
  })

  test("an explicit tool deny or ask on other agents is never overwritten", () => {
    const entry = {
      id: "custom",
      permissions: [
        { action: "*", resource: "*", effect: "deny" as const },
        { action: "code_beaver_review_*", resource: "*", effect: "deny" as const },
        { action: "code_beaver_resolve", resource: "*", effect: "ask" as const },
      ] as { action: string; resource: string; effect: "allow" | "deny" | "ask" }[],
    }
    applyReviewToolPermissions({ list: () => [entry], update: (_id, update) => update(entry) })
    expect(entry.permissions.filter((rule) => rule.action === "code_beaver_review_publish")).toEqual([])
    expect(entry.permissions.filter((rule) => rule.action === "code_beaver_resolve")).toEqual([
      { action: "code_beaver_resolve", resource: "*", effect: "ask" },
    ])
    expect(entry.permissions).toContainEqual({ action: "code_beaver_findings_get", resource: "*", effect: "allow" })
  })
})
