import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { Host } from "@opencode/plugin/host"

describe("installed host contracts", () => {
  const hostSession = process.env.CODE_BEAVER_HOST_SESSION
  test.skipIf(!hostSession)(
    "installed vendored runtime loads, mounts, expands and closes the real plugin",
    async () => {
      const child = Bun.spawn(
        ["python3", new URL("./installed-host-smoke.py", import.meta.url).pathname, "--session", hostSession!],
        { stdout: "pipe", stderr: "pipe" },
      )
      const [stdout, stderr, exit] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ])
      expect({ exit, stderr }).toEqual({ exit: 0, stderr: "" })
      expect(JSON.parse(stdout).plugin_errors).toBe(0)
    },
    180_000,
  )

  test("the matching host loader imports replacement server and TSX entrypoints", async () => {
    const server = (await Host.load(new URL("../src/hosts/opencode/server.ts", import.meta.url).pathname)) as {
      default: { id: string; setup: unknown }
    }
    const tui = (await Host.load(new URL("../src/hosts/opencode/tui.tsx", import.meta.url).pathname)) as {
      default: { id: string; setup: unknown }
    }
    expect(server.default.id).toBe("code-beaver")
    expect(tui.default.id).toBe("code-beaver-tui")
    expect(typeof server.default.setup).toBe("function")
    expect(typeof tui.default.setup).toBe("function")
  })

  test("installed plugin types expose session panels and permission evaluation hooks", async () => {
    const plugin = new URL(import.meta.resolve("@opencode/plugin")).pathname
    const dist = path.resolve(path.dirname(plugin), "..")
    const tui = await readFile(path.join(dist, "tui", "context.d.ts"), "utf8")
    const permissions = await readFile(path.join(dist, "promise", "permission.d.ts"), "utf8")
    expect(tui).toContain('readonly "session.panel": PanelInput')
    expect(tui).toContain("readonly toggleFullscreen")
    expect(permissions).toContain("PermissionEvaluation")
    expect(permissions).toContain("effect: Permission.Effect")
  })

  test("root entries resolve server and TUI to the src/hosts/opencode runtime", async () => {
    const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"))
    expect(pkg.exports["./server-v2"]).toBe("./src/hosts/opencode/server.ts")
    expect(pkg.exports["./tui-v2"]).toBe("./src/hosts/opencode/tui.tsx")
    expect(pkg.exports["./server"]).toBe("./src/hosts/opencode/server.ts")
    expect(pkg.exports["./tui"]).toBe("./src/hosts/opencode/tui.tsx")
    // A directory install resolves by file convention to the root forwarders, which must
    // re-export the src/hosts/opencode runtime and nothing else.
    const entrypoints = Host.resolve({ directory: new URL("..", import.meta.url).pathname })
    expect(entrypoints.server).toEndWith("/code-beaver/server.ts")
    expect(entrypoints.tui).toEndWith("/code-beaver/tui.tsx")
    const server = await import(entrypoints.server!)
    const tui = await import(entrypoints.tui!)
    const runtimeServer = await import("../src/hosts/opencode/server.ts")
    const runtimeTui = await import("../src/hosts/opencode/tui.tsx")
    expect(server.default).toBe(runtimeServer.default)
    expect(tui.default).toBe(runtimeTui.default)
    // The legacy runtime is retired; no root index.mjs/tui.mjs may shadow the src entries.
    for (const legacy of ["../index.mjs", "../tui.mjs"])
      expect(await readFile(new URL(legacy, import.meta.url), "utf8").catch(() => undefined)).toBeUndefined()
  })
})

import { readFileSync } from "node:fs"

test("the plugin registers no /code-beaver command; the code-beaver-review skill is the agent's way in", () => {
  const server = readFileSync(new URL("../src/hosts/opencode/server.ts", import.meta.url), "utf8")
  expect(server).not.toContain('name: "code-beaver"')
  // The former /code-beaver-explain command opened Plannotator; Code Beaver no longer depends on it.
  expect(server).not.toContain('name: "code-beaver-explain"')
  expect(server).not.toMatch(/plannotator/i)
})
