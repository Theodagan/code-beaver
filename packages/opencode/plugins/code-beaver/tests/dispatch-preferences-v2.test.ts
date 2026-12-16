import { describe, expect, test } from "bun:test"
import { createDispatchPreferences, DISPATCH_STORAGE_KEY } from "../src/ui/state/dispatch-preferences"
import type { DispatchTarget } from "../src/contracts/review"

describe("dispatch preferences", () => {
  test("missing storage explicitly falls back in memory with the interactive default", () => {
    const prefs = createDispatchPreferences(undefined as never)
    expect(prefs.defaultTarget()).toBe("interactive")
    expect(prefs.target()).toBe("interactive")
  })

  /** In-memory preferences where writes mutate the backing record (mirrors ctx.storage). */
  function memoryPreferences() {
    type Stored = { defaultTarget: DispatchTarget; lastTarget?: DispatchTarget; fixNowImplementer?: unknown }
    const backing: { key?: Stored } = {}
    return {
      backing,
      prefs: createDispatchPreferences({
        store: (key: string, { initial }: { initial: object }) => {
          backing.key ??= structuredClone(initial)
          return [
            backing.key,
            async (mutate: (draft: Stored) => void) => {
              mutate(backing.key!)
            },
          ] as const
        },
      } as never),
    }
  }

  /** Re-points the backing record in place, like an older client wrote it. */
  function reseed(backing: { key?: { defaultTarget: DispatchTarget; lastTarget?: DispatchTarget; fixNowImplementer?: unknown } }, values: Record<string, unknown>) {
    Object.assign(backing.key!, values)
  }

  test("both modes persist, and a new default resets the remembered choice", () => {
    const { prefs, backing } = memoryPreferences()
    prefs.remember("task")
    expect(prefs.target()).toBe("task")
    prefs.setDefault("task")
    expect(storedDefault(backing)).toBe("task")
    // Applying a default resets the remembered quick-dispatch choice to it.
    expect(prefs.target()).toBe("task")
    prefs.remember("interactive")
    expect(prefs.target()).toBe("interactive")
    expect(prefs.defaultTarget()).toBe("task")
  })

  test("legacy stored modes migrate: plan → interactive, berlioz → task; unknown values fall out", () => {
    const { prefs, backing } = memoryPreferences()
    reseed(backing, { defaultTarget: "plan", lastTarget: "berlioz" })
    expect(prefs.defaultTarget()).toBe("interactive")
    expect(prefs.target()).toBe("task")
    // Same migration for the reversed legacy pairing.
    reseed(backing, { defaultTarget: "berlioz", lastTarget: "plan" })
    expect(prefs.defaultTarget()).toBe("task")
    expect(prefs.target()).toBe("interactive")
    // Anything malformed falls back to the default default.
    reseed(backing, { defaultTarget: "subagent", lastTarget: 42 })
    expect(prefs.defaultTarget()).toBe("interactive")
    expect(prefs.target()).toBe("interactive")
  })

  test("the old Fix Now implementer preference is dead weight: stored values are ignored", () => {
    const { prefs, backing } = memoryPreferences()
    // A pre-migration record carries the retired implementer preference; it stays unread.
    reseed(backing, { defaultTarget: "plan", lastTarget: "berlioz", fixNowImplementer: "berlioz" })
    expect(storedDefault(backing)).toBe("plan")
    expect(backing.key!.fixNowImplementer).toBe("berlioz")
    // The migrated modes are honored and nothing writes the old preference back.
    expect(prefs.defaultTarget()).toBe("interactive")
    expect(prefs.target()).toBe("task")
    // Remembering a choice only touches the mode fields.
    prefs.remember("interactive")
    expect(prefs.target()).toBe("interactive")
    expect(backing.key!.fixNowImplementer).toBe("berlioz")
  })
})

function storedDefault(backing: { key?: { defaultTarget?: DispatchTarget; lastTarget?: DispatchTarget; fixNowImplementer?: unknown } }) {
  return backing.key!.defaultTarget
}
