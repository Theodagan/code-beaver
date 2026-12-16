import { expect, test } from "bun:test"
import { mkdtemp, writeFile, readFile, rm, stat, utimes } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createExplainerService } from "../src/modules/presentations/application/explainer-service"
import { createExplainerFiles } from "../src/modules/presentations/adapters/driven/explainer-files.adapter"
import { createReviewSourceAdapter } from "../src/modules/reviews/adapters/driven/review-source.adapter"
import { MemoryStorage, seed } from "./helpers-v2"

const spec = {
  summary: "Original explanation",
  frames: [{ file: "file.txt", line: 1, role: "failure", title: "Failure" }],
}
const requestId = (brief: string) => /Explain request ID: ([^\n]+)/.exec(brief)![1]!

for (const drift of ["version", "epoch", "source", "same-size source", "expiry"] as const) {
  test(`Explain refuses ${drift} drift before writing artifacts or finding records`, async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "cb-fresh-"))
    try {
      await writeFile(path.join(directory, "file.txt"), "before\n")
      const { store, context } = await seed(new MemoryStorage(), directory)
      let at = 100
      const service = createExplainerService(
        {
          store,
          checkouts: { resolve: async () => context },
          files: createExplainerFiles(),
          source: createReviewSourceAdapter(),
        },
        () => at,
      )
      const requestID = requestId(await service.brief(directory, "CB-0001"))
      if (drift === "version")
        await store.mutate(context, undefined, (state) => {
          state.findings[0]!.version++
        })
      if (drift === "epoch")
        await store.mutate(context, undefined, (state) => {
          state.epoch = (state.epoch ?? 0) + 1
        })
      if (drift === "source") await writeFile(path.join(directory, "file.txt"), "changed source\n")
      if (drift === "same-size source") {
        const file = path.join(directory, "file.txt"),
          previous = await stat(file)
        await writeFile(file, "after!\n")
        await utimes(file, previous.atime, previous.mtime)
      }
      if (drift === "expiry") at += 30 * 60 * 1000
      await expect(service.publish(directory, "CB-0001", spec, "Sherlock", requestID)).rejects.toThrow(
        /stale|changed|expired/,
      )
      expect((await store.get(context)).findings[0]!.explainer).toBeUndefined()
      await expect(readFile(path.join(directory, ".code-beaver/explainers/CB-0001.html"))).rejects.toThrow()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
}

test("Explain binds finding/checkout identity, detects mid-render changes and consumes successful requests", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "cb-fresh-"))
  try {
    await writeFile(path.join(directory, "file.txt"), "before\n")
    const { store, context } = await seed(new MemoryStorage(), directory)
    let checkout = context,
      changeDuringRead = false
    const files = createExplainerFiles()
    const service = createExplainerService(
      {
        store,
        checkouts: { resolve: async () => checkout },
        source: createReviewSourceAdapter(),
        files: {
          ...files,
          read: async (dir, file) => {
            const text = await files.read(dir, file)
            if (changeDuringRead) await writeFile(path.join(dir, file), "changed during rendering\n")
            return text
          },
        },
      },
      () => 100,
    )
    const requestID = requestId(await service.brief(directory, "CB-0001"))
    await expect(service.publish(directory, "CB-0002", spec, "Sherlock", requestID)).rejects.toThrow(
      "different finding",
    )
    checkout = { ...context, checkoutId: "b".repeat(64) }
    await expect(service.publish(directory, "CB-0001", spec, "Sherlock", requestID)).rejects.toThrow(
      "different finding or checkout",
    )
    checkout = context
    changeDuringRead = true
    await expect(service.publish(directory, "CB-0001", spec, "Sherlock", requestID)).rejects.toThrow(
      "source changed while rendering",
    )
    expect((await store.get(context)).findings[0]!.explainer).toBeUndefined()
    changeDuringRead = false
    const fresh = requestId(await service.brief(directory, "CB-0001"))
    await service.publish(directory, "CB-0001", spec, "Sherlock", fresh)
    const finding = (await store.get(context)).findings[0]!
    expect(finding.explainer!.provenance).toMatchObject({
      kind: "current-checkout",
      checkoutId: context.checkoutId,
      findingVersion: finding.version,
    })
    expect(await readFile(path.join(directory, ".code-beaver/explainers/CB-0001.html"), "utf8")).toContain(
      "not historical review source",
    )
    await expect(service.publish(directory, "CB-0001", spec, "Sherlock", fresh)).rejects.toThrow(
      "expired or unavailable",
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
