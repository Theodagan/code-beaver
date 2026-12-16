import { describe, expect, test } from "bun:test"
import { MemoryStorage, seed } from "./helpers-v2"
import { wireFindingsService as createFindingsService } from "../src/main/services"
import { displayPreferences } from "../src/ui/state/review-presentation"
import { settingsResponse } from "../src/ui/state/rpc-client"

describe("checkout display settings", () => {
  test("old records default on; independent updates preserve each other and explicit false", async () => {
    const storage = new MemoryStorage()
    const { context } = await seed(storage)
    const service = createFindingsService(storage, () => 100)
    let current = await service.get(context)
    expect(displayPreferences(current.settings)).toEqual({ mascot: true, motion: true })
    await service.updateSettings(context, current.revision, {
      reviewerId: "Sherlock",
      base: "main",
      display: { mascot: false, motion: false },
    })
    current = await service.get(context)
    await service.updateSettings(context, current.revision, { reviewerId: "Build", base: "other" })
    current = await service.get(context)
    expect(current.settings).toEqual({ reviewerId: "Build", base: "other", display: { mascot: false, motion: false } })
    await service.updateSettings(context, current.revision, { base: "other", display: { mascot: true } })
    const reloaded = await createFindingsService(storage, () => 100).get(context)
    expect(reloaded.settings).toEqual({ reviewerId: "Build", base: "other", display: { mascot: true, motion: false } })
    await expect(service.updateSettings(context, current.revision, { base: "other", display: { motion: true } })).rejects.toThrow()
    await expect(
      service.updateSettings(context, reloaded.revision, { base: "other", display: { motion: "no" as never } }),
    ).rejects.toThrow("booleans")
    expect(displayPreferences((await service.get(context)).settings)).toEqual({ mascot: true, motion: false })
  })

  test("settings response rejects invalid display values but accepts older payloads", () => {
    const response = {
      revision: 0,
      settings: { reviewerId: "Sherlock" },
      agents: [{ id: "Sherlock", name: "Sherlock", mode: "primary", edits: false }],
      roles: { reviewer: "Sherlock" },
    }
    expect(settingsResponse(response).settings.reviewerId).toBe("Sherlock")
    expect(() =>
      settingsResponse({ ...response, settings: { ...response.settings, display: { motion: "true" as never } } }),
    ).toThrow("display")
  })
})
