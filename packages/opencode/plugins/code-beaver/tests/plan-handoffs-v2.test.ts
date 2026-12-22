import { describe, expect, test } from "bun:test"
import { createPlanHandoffs, spliceHandoffs, type PlanHandoff } from "../src/hosts/opencode/plan-handoffs"

const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] })
const handoff = (id: string, anchor: string, text: string, at = 1): PlanHandoff => ({ id, anchor, text, at })
const texts = (messages: { content: unknown }[]) => messages.map((m) => (m.content as { text: string }[])[0]!.text)

function memoryStorage() {
  const data = new Map<string, unknown>()
  return { data, get: async (key: string) => data.get(key), set: async (key: string, value: unknown) => void data.set(key, value) }
}

describe("plan hand-offs survive every request of the session", () => {
  test("each packet follows its own dispatch line, on every step and every later turn", async () => {
    const plans = createPlanHandoffs(memoryStorage())
    await plans.remember("s1", handoff("d1", "Dispatching 1 finding to plan (dispatch aaaaaa).", "PACKET A"))
    await plans.remember("s1", handoff("d2", "Dispatching 1 finding to plan (dispatch bbbbbb).", "PACKET B"))
    const history = () => [
      user("hello"),
      user("Dispatching 1 finding to plan (dispatch aaaaaa)."),
      { role: "assistant", content: [{ type: "text", text: "Which approach?" }] },
      user("the first one"),
      user("Dispatching 1 finding to plan (dispatch bbbbbb)."),
      { role: "tool", content: [{ type: "text", text: "file contents" }] },
    ]
    // OpenCode rebuilds the messages from the saved conversation for each request: the packets
    // come back every time, not only on the first request.
    for (let request = 0; request < 3; request++) {
      const event = { sessionID: "s1", messages: history() }
      expect(await plans.apply(event)).toBe(2)
      expect(texts(event.messages)).toEqual([
        "hello",
        "Dispatching 1 finding to plan (dispatch aaaaaa).",
        "PACKET A",
        "Which approach?",
        "the first one",
        "Dispatching 1 finding to plan (dispatch bbbbbb).",
        "PACKET B",
        "file contents",
      ])
    }
  })

  test("another session, a reverted or compacted-away line, and a repeat call add nothing", async () => {
    const plans = createPlanHandoffs(memoryStorage())
    await plans.remember("s1", handoff("d1", "Dispatching 2 findings to plan (dispatch cccccc).", "PACKET"))
    expect(await plans.apply({ sessionID: "other", messages: [user("Dispatching 2 findings to plan (dispatch cccccc).")] })).toBe(0)
    expect(await plans.apply({ sessionID: "s1", messages: [user("summary of earlier work")] })).toBe(0)
    const messages = [user("Dispatching 2 findings to plan (dispatch cccccc).")]
    expect(spliceHandoffs(messages, [handoff("d1", "Dispatching 2 findings to plan (dispatch cccccc).", "PACKET")])).toBe(1)
    expect(spliceHandoffs(messages, [handoff("d1", "Dispatching 2 findings to plan (dispatch cccccc).", "PACKET")])).toBe(0)
    expect(texts(messages)).toEqual(["Dispatching 2 findings to plan (dispatch cccccc).", "PACKET"])
  })

  test("a replayed dispatch replaces its stored packet and the session keeps the latest twenty", async () => {
    const storage = memoryStorage()
    const plans = createPlanHandoffs(storage)
    await plans.remember("s1", handoff("d1", "line", "OLD"))
    await plans.remember("s1", handoff("d1", "line", "NEW"))
    expect((await plans.read("s1")).map((item) => item.text)).toEqual(["NEW"])
    for (let i = 0; i < 25; i++) await plans.remember("s1", handoff(`x${i}`, `line ${i}`, `P${i}`))
    const kept = await plans.read("s1")
    expect(kept).toHaveLength(20)
    expect(kept.at(-1)!.id).toBe("x24")
  })
})
