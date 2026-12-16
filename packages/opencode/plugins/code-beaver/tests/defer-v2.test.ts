import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import path from "node:path"
import os from "node:os"
import { wireDeferService as createDeferService } from "../src/main/services"
import { MemoryStorage, seed } from "./helpers-v2"

describe("deferred issues", () => {
  test("uses the shared safe writer, persists its link, and never marks fixed", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "code-beaver-defer-"))
    try {
      const storage = new MemoryStorage()
      const { store, context } = await seed(storage, directory)
      const service = createDeferService(storage, () => 100)
      const input = {
        sessionID: "parent",
        findingId: "CB-0001",
        expectedVersion: 1,
        actionID: "defer-1",
        confirmed: true as const,
      }
      const written = await service.defer(context, input)
      expect(written.path).toStartWith("docs/issues/")
      expect(await readFile(path.join(directory, written.path!), "utf8")).toContain("**Status**: Deferred")
      expect((await store.get(context)).findings[0]?.state).toBe("deferred")
      expect((await service.defer(context, input)).path).toBe(written.path)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
