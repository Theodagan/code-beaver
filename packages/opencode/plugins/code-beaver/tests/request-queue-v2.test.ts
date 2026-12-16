import { describe, expect, test } from "bun:test"
import { createRequestQueue } from "../src/main/request-queue"

const gate = () => {
  let open!: () => void
  const promise = new Promise<void>((resolve) => (open = resolve))
  return { promise, open }
}

describe("plugin request queue", () => {
  test("runs jobs one at a time in arrival order", async () => {
    const queue = createRequestQueue()
    const order: string[] = []
    const first = gate()
    const a = queue.run("normal", async () => {
      order.push("a:start")
      await first.promise
      order.push("a:end")
    })
    const b = queue.run("normal", async () => void order.push("b"))
    await Promise.resolve()
    expect(order).toEqual(["a:start"])
    expect(queue.size()).toBe(2)
    first.open()
    await Promise.all([a, b])
    expect(order).toEqual(["a:start", "a:end", "b"])
    expect(queue.size()).toBe(0)
  })

  test("control jobs jump waiting normal jobs but never preempt the running one", async () => {
    const queue = createRequestQueue()
    const order: string[] = []
    const hold = gate()
    const running = queue.run("normal", async () => {
      order.push("running")
      await hold.promise
    })
    const waiting = queue.run("normal", async () => void order.push("normal"))
    const stop = queue.run("control", async () => void order.push("control"))
    hold.open()
    await Promise.all([running, waiting, stop])
    expect(order).toEqual(["running", "control", "normal"])
  })

  test("a failing job rejects only its caller and the queue keeps draining", async () => {
    const queue = createRequestQueue()
    const failed = queue.run("normal", async () => {
      throw new Error("boom")
    })
    const ok = queue.run("normal", () => "fine")
    await expect(failed).rejects.toThrow("boom")
    await expect(ok).resolves.toBe("fine")
  })

  test("a job may fire a follow-up without awaiting it", async () => {
    const queue = createRequestQueue()
    let followed: Promise<string> | undefined
    await queue.run("normal", async () => {
      followed = queue.run("normal", () => "later")
    })
    await expect(followed).resolves.toBe("later")
  })
})
