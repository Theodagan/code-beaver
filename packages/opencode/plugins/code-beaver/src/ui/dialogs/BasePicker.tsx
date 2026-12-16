/** @jsxImportSource @opentui/solid */
// Wireframe §3: `dialog.show` with an <input> filter over a <select> of `git.refs`.
import { createSignal } from "solid-js"
import type { KeyEvent, SelectRenderable } from "@opentui/core"
import { usePlugin } from "@opencode/plugin/tui"
import type { GitRef } from "../../contracts/review"
import { Button } from "../shared/Controls.tsx"
import { role } from "../shared/kit.ts"
import { showDialog, type DialogContext } from "./show.tsx"

const NAME_WIDTH = 20

export function refDescription(ref: GitRef) {
  const kind = ref.kind === "remote" ? (ref.default ? "remote HEAD" : "remote") : ref.kind === "tag" ? "tag" : "local"
  return `${kind} · ${ref.sha.slice(0, 7)}`
}

/** Case-insensitive name match, or a SHA prefix; the remote default branch first. */
export function filterRefs(refs: readonly GitRef[], query: string) {
  const needle = query.trim().toLowerCase()
  return refs
    .filter(
      (ref) => !needle || ref.name.toLowerCase().includes(needle) || (needle.length >= 4 && ref.sha.startsWith(needle)),
    )
    .sort((a, b) => Number(!!b.default) - Number(!!a.default))
}

/** A typed value that names no listed ref must at least look like a revision. */
export function plausibleRef(value: string) {
  return /^[A-Za-z0-9][A-Za-z0-9._/@{}~^-]*$/.test(value.trim()) && !value.includes("..")
}

export interface BasePickerProps {
  refs: readonly GitRef[]
  current?: string
  title?: string
  /** Saves (or returns) the choice; resolves to an error message to keep the picker open. */
  onApply: (ref: string) => Promise<string | undefined> | string | undefined
  onCancel?: () => void
}

export function BasePicker(props: BasePickerProps) {
  const ctx = usePlugin()
  const [query, setQuery] = createSignal("")
  const [error, setError] = createSignal<string>()
  const [applying, setApplying] = createSignal(false)
  let select: SelectRenderable | undefined
  const filtered = () => filterRefs(props.refs, query())
  const options = () =>
    filtered().map((ref) => ({
      name: `${ref.name.padEnd(NAME_WIDTH)} ${refDescription(ref)}`,
      description: "",
      value: ref.name,
    }))
  async function apply(value: string) {
    const ref = value.trim()
    if (!ref || applying()) return
    if (!props.refs.some((item) => item.name === ref) && !plausibleRef(ref)) {
      setError(`"${ref}" is not a branch, tag or revision`)
      return
    }
    setApplying(true)
    try {
      const problem = await props.onApply(ref)
      if (problem) setError(problem)
    } finally {
      setApplying(false)
    }
  }
  const submit = () => {
    const highlighted = select?.getSelectedOption()?.value as string | undefined
    void apply(filtered().length ? (highlighted ?? filtered()[0].name) : query())
  }
  // The filter keeps focus; ↑↓ move the list under it.
  const navigate = (key: KeyEvent) => {
    if (key.name === "up" || key.name === "down") {
      key.preventDefault()
      if (key.name === "up") select?.moveUp()
      else select?.moveDown()
    }
  }
  return (
    <box
      id="cb-base-picker"
      flexDirection="column"
      paddingLeft={1}
      paddingRight={1}
      border
      borderStyle="rounded"
      borderColor={role(ctx.theme, "line")}
      paddingTop={1}
      paddingBottom={1}
      gap={1}
      flexShrink={0}
    >
      <text fg={role(ctx.theme, "text")} wrapMode="word">
        <b>{props.title ?? "Compare against"}</b>
      </text>
      <box
        border
        borderStyle="rounded"
        borderColor={role(ctx.theme, "line")}
        focusedBorderColor={role(ctx.theme, "focus")}
        paddingLeft={1}
        paddingRight={1}
        flexShrink={0}
      >
        <input
          id="cb-base-filter"
          focused
          placeholder="Filter branches, tags, or type a SHA…"
          onInput={(value) => {
            setQuery(value)
            setError(undefined)
            select?.setSelectedIndex(0)
          }}
          onSubmit={() => submit()}
          onKeyDown={navigate}
        />
      </box>
      <select
        id="cb-base-list"
        ref={(node: SelectRenderable) => (select = node)}
        height={Math.max(1, Math.min(10, options().length))}
        showDescription={false}
        options={options()}
        backgroundColor={role(ctx.theme, "surface")}
        focusedBackgroundColor={role(ctx.theme, "surface")}
        textColor={role(ctx.theme, "text")}
        focusedTextColor={role(ctx.theme, "text")}
        selectedBackgroundColor={role(ctx.theme, "selected")}
        selectedTextColor={role(ctx.theme, "text")}
        onSelect={(_, option) => {
          if (option) void apply(String(option.value))
        }}
      />
      {error() ? (
        <text id="cb-base-error" fg={role(ctx.theme, "high")} wrapMode="word">
          {error()}
        </text>
      ) : null}
      {!options().length && query().trim() ? (
        <text fg={role(ctx.theme, "dim")} wrapMode="none">
          {`enter uses "${query().trim()}"`}
        </text>
      ) : null}
      <box flexDirection="row" justifyContent="flex-end" gap={1} flexShrink={0}>
        <Button id="cb-base-cancel" label="Cancel" tone="navigation" onPress={() => props.onCancel?.()} />
        <Button
          id="cb-base-apply"
          label="Apply"
          primary
          disabled={applying() || (!filtered().length && !query().trim())}
          onPress={submit}
        />
      </box>
      <text fg={role(ctx.theme, "dim")} wrapMode="none" marginTop={1}>
        ↑↓ choose · enter apply · esc cancel
      </text>
    </box>
  )
}

/** Opens the picker; resolves to the applied ref, or undefined when cancelled. */
export function pickBase(
  ctx: DialogContext,
  input: Omit<BasePickerProps, "onApply" | "onCancel"> & {
    onApply?: (ref: string) => Promise<string | undefined> | string | undefined
  },
) {
  return showDialog<string>(ctx, (done) => (
    <BasePicker
      {...input}
      onApply={async (ref) => {
        const problem = await input.onApply?.(ref)
        if (!problem) done(ref)
        return problem
      }}
      onCancel={() => done(undefined)}
    />
  ))
}
