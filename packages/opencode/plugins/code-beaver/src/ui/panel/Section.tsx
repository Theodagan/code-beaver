/** @jsxImportSource @opentui/solid */
import { createContext, createSignal, useContext, type Accessor, type Setter } from "solid-js"
import type { JSX } from "@opentui/solid"
import { Heading } from "../shared/Controls.tsx"
import type { Role } from "../shared/kit.ts"

export const SectionStateContext = createContext<[Accessor<Record<string, boolean>>, Setter<Record<string, boolean>>]>()

/** Keep editors mounted while collapsed; remember each finding/report's reading state. */
export function Section(props: {
  id: string
  stateKey: string
  title: string
  titleAction?: JSX.Element
  meta?: JSX.Element
  metaTone?: Role
  compact?: boolean
  children: JSX.Element
}) {
  const [state, setState] = useContext(SectionStateContext) ?? createSignal<Record<string, boolean>>({})
  const collapsed = () => state()[props.stateKey] === true
  return (
    <box flexDirection="column" flexShrink={0}>
      <Heading
        id={`${props.id}-toggle`}
        text={props.title}
        titleAction={props.titleAction}
        compact={props.compact}
        meta={props.meta}
        metaTone={props.metaTone}
        collapsed={collapsed()}
        onToggle={() => setState((value) => ({ ...value, [props.stateKey]: !collapsed() }))}
      />
      <box
        id={`${props.id}-body`}
        flexDirection="column"
        flexShrink={0}
        visible={!collapsed()}
        height={collapsed() ? 0 : undefined}
        overflow="hidden"
      >
        {props.children}
      </box>
    </box>
  )
}
