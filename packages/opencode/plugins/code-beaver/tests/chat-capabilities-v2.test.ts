import { expect, test } from "bun:test"
import { readFile } from "node:fs/promises"

test("installed TUI capability evidence supports honest passive/context fallback without extra language registration", async () => {
  const declaration = await readFile(
    new URL("../node_modules/@opencode/plugin/dist/tui/context.d.ts", import.meta.url),
    "utf8",
  )
  const ui = declaration.slice(
    declaration.indexOf("export interface UI"),
    declaration.indexOf("export interface Context"),
  )
  expect(declaration).toContain("registerCodeBlockRenderer")
  expect(ui).not.toMatch(/readonly (?:prompt|attachment|appendMessage):/)
  expect(ui).toContain("readonly slot")
  const client = await readFile(
    new URL("../node_modules/@opencode/client/dist/effect/api/api.d.ts", import.meta.url),
    "utf8",
  )
  expect(client).toContain("SessionContextOutput = ReadonlyArray<SessionMessage.Info>")
  const transport = await readFile(new URL("../src/ui/shared/context-transport.ts", import.meta.url), "utf8")
  // The documented transports only: composer append first, noReply injection next, clipboard last.
  expect(transport).toContain("prompt.append")
  expect(transport).toContain("noReply")
  expect(transport).toContain("copyToClipboardOSC52")
  const tui = await readFile(new URL("../src/hosts/opencode/tui.tsx", import.meta.url), "utf8")
  expect(tui).not.toContain('registerCodeBlockRenderer("mermaid"')
  const dependencies = await readFile(new URL("../package.json", import.meta.url), "utf8")
  expect(dependencies).not.toMatch(/"(?:merman|@opentui\/mermaid)"/)
  // No verified Merman adapter is installed: leave ordinary Mermaid fences to host/text fallback.
})
