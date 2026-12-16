import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { wireMaintenanceService as createMaintenanceService } from "../src/main/services"
import { checkout, fakeHost, seed } from "./helpers-v2"

describe("checkout maintenance and legacy reset", () => {
  test("inventory-bound reset requires separate confirmation and preserves unrelated data", async () => {
    const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "code-beaver-reset-")))
    try {
      const fixture = fakeHost(directory)
      const context = { ...checkout, canonicalDirectory: directory }
      await seed(fixture.storage, directory)
      await fixture.storage.set("findings-v1:parent", {
        directory,
        findings: [{}],
        reviews: { old: {} },
        assignments: {},
      })
      await fixture.storage.set("presentation:parent", { request: { evidence: "old payload" } })
      await fixture.storage.set("unrelated", { keep: true })
      await writeFile(path.join(directory, "user-document.md"), "keep this")
      const service = createMaintenanceService(fixture.host, () => 100)
      const inventory = await service.inspectReset(context)
      expect(inventory.legacySessions).toHaveLength(1)
      await expect(
        service.reset(context, { token: inventory.token, confirmedLegacyReset: false as never }),
      ).rejects.toThrow("Separate")
      await expect(service.reset(context, { token: "stale", confirmedLegacyReset: true })).rejects.toThrow("changed")
      await service.reset(context, { token: inventory.token, confirmedLegacyReset: true })
      expect(await fixture.storage.get("findings-v1:parent")).toBeUndefined()
      expect(await fixture.storage.get("presentation:parent")).toBeUndefined()
      expect(await fixture.storage.get("unrelated")).toEqual({ keep: true })
      expect(await readFile(path.join(directory, "user-document.md"), "utf8")).toBe("keep this")
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  test("active legacy writers block reset and replacement writes", async () => {
    const fixture = fakeHost()
    await fixture.storage.set("findings-v1:parent", {
      directory: checkout.canonicalDirectory,
      assignments: { old: { id: "old", childID: "child", status: "uncertain" } },
    })
    const service = createMaintenanceService(fixture.host, () => 100)
    const inventory = await service.inspectReset(checkout)
    expect(inventory.blocked).toBe(true)
    await expect(service.assertLegacySettled(checkout)).rejects.toThrow("Legacy")
    await expect(service.reset(checkout, { token: inventory.token, confirmedLegacyReset: true })).rejects.toThrow(
      "writers",
    )
  })
})
