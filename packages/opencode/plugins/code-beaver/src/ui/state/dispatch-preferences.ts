import { createSignal } from "solid-js"
import type { Context } from "@opencode/plugin/tui/context"
import type { DispatchTarget } from "../../contracts/review"

interface Stored {
  /** Settings → Dispatch → Default target (the dispatch mode, not an agent). */
  defaultTarget: DispatchTarget
  /** The quick-dispatch segmented control remembers the last mode choice. */
  lastTarget?: DispatchTarget
  /** Legacy implementer preference; removed now that Fix Now resolves `fixNowAgent` from settings. */
  fixNowImplementer?: unknown
}

export const DISPATCH_STORAGE_KEY = "code-beaver.dispatch"

/** Mode ids migrate: stored `plan` → interactive, `berlioz` → task; unknown values fall out. */
function toMode(value: unknown): DispatchTarget | undefined {
  if (value === "plan" || value === "interactive") return "interactive"
  if (value === "berlioz" || value === "task") return "task"
  return undefined
}

/**
 * Client-side dispatch mode preferences. The settings RPC has no default-target field (its
 * schema is closed), so this persists through `ctx.storage` (durable, synced across TUIs),
 * with an in-memory fallback when the host offers no storage. Fix Now is a settings role
 * (`fixNowAgent`) now — any stored implementer preference is dead weight and stays ignored.
 */
export function createDispatchPreferences(storage?: Pick<Context["storage"], "store">) {
  let read: () => Stored
  let write: (mutation: (draft: Stored) => void) => void
  const store = storage?.store?.<Stored>(DISPATCH_STORAGE_KEY, {
    initial: { defaultTarget: "interactive" satisfies DispatchTarget },
  })
  if (store) {
    const [state, update] = store
    read = () => state
    write = (mutation) => {
      void update(mutation)
    }
  } else {
    const [state, setState] = createSignal<Stored>({ defaultTarget: "interactive" })
    read = state
    write = (mutation) =>
      setState((current) => {
        const next = { ...current }
        mutation(next)
        return next
      })
  }
  const defaultTarget = () => toMode(read().defaultTarget) ?? "interactive"
  return {
    defaultTarget,
    /** The segmented control's value: the last mode choice, else the Settings default. */
    target: (): DispatchTarget => toMode(read().lastTarget) ?? defaultTarget(),
    remember(target: DispatchTarget) {
      write((draft) => {
        draft.lastTarget = target
      })
    },
    /** Applying a new default resets the remembered choice to it. */
    setDefault(target: DispatchTarget) {
      write((draft) => {
        draft.defaultTarget = target
        draft.lastTarget = undefined
      })
    },
  }
}

export type DispatchPreferences = ReturnType<typeof createDispatchPreferences>

/**
 * Read-only target labels for dispatch records: the two modes plus the record ids older
 * receipts may still carry (`agent` covers everything meaningful). New labels read the
 * record's resolved agent, so these only persist for legacy receipts without one.
 */
export const TARGET_LABEL: Record<string, string> = {
  interactive: "Plan",
  task: "Task",
  plan: "Plan",
  berlioz: "Berlioz",
  build: "Build",
  agent: "Agent",
}
