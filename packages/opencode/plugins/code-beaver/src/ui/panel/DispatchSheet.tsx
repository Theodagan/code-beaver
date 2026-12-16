/** @jsxImportSource @opentui/solid */
// Wireframe §6: the dispatch sheet: each selected finding with its fix, then Send to.
import { createMemo } from "solid-js"
import { useRenderer } from "@opentui/solid"
import { syntaxStyleFor } from "../shared/syntax-style.ts"
import * as Solid from "solid-js"
import { usePlugin } from "@opencode/plugin/tui"
import type { DispatchTarget } from "../../contracts/review"
import { activateOn, Link, Rule, SEVERITY_ROLE } from "../shared/Controls.tsx"
import { role, SEVERITY } from "../shared/kit.ts"
import { isSteered } from "../state/grouping.ts"
import { TARGET_LABEL } from "../state/dispatch-preferences.ts"
import { Section } from "./Section.tsx"
import type { PanelController } from "./types"
import { Toolbar } from "../shared/Toolbar.tsx"

/** The two dispatch modes with what each one leads to; the label names the resolved agent. */
export const DISPATCH_TARGETS: readonly { id: DispatchTarget; flow: string; command: string }[] = [
  { id: "interactive", flow: "Fix plan → agreed in chat", command: "/triage-findings" },
  { id: "task", flow: "One child session per finding → verify", command: "/triage-fix-dispatch" },
]

/** Labels for the two cards: the resolved agent's name, falling back to the mode's own. */
const targetLabel = (c: PanelController, id: DispatchTarget) => c.targetNames()[id] ?? TARGET_LABEL[id]

export function DispatchSheet(props: { controller: PanelController }) {
  const ctx = usePlugin()
  const renderer = useRenderer()
  const syntax = createMemo(() => syntaxStyleFor(ctx.theme, renderer))
  const c = props.controller
  const items = () => c.dispatchItems()
  return (
    <box id="cb-dispatch-screen" flexDirection="column" width="100%" height="100%" minHeight={0} paddingTop={1}>
      <box flexDirection="row" width="100%" gap={1} height={1} flexShrink={0}>
        <text fg={role(ctx.theme, "text")} width={1} flexGrow={1} minWidth={0} truncate>
          <b>Dispatch</b>
        </text>
        <box flexDirection="row" gap={1} flexShrink={0}>
          <Link id="cb-prev" label="⬅" disabled={!c.ordered().length} onPress={() => c.prev()} />
          <text id="cb-finding-position" fg={role(ctx.theme, "text")}>
            <b>{`${c.ordered().length + 1} / ${c.ordered().length + 1}`}</b>
          </text>
          <Link id="cb-next" label="⮕" disabled onPress={() => {}} />
        </box>
      </box>
      <scrollbox
        id="cb-dispatch-sheet"
        width="100%"
        height="100%"
        minHeight={0}
        scrollY
        scrollX={false}
        horizontalScrollbarOptions={{ height: 0 }}
        contentOptions={{ width: "100%", minWidth: 0, flexDirection: "column" }}
      >
        <box flexDirection="column" justifyContent="center" height={3} flexShrink={0}>
          <text fg={role(ctx.theme, "text")}>
            <b>Dispatch findings</b>
          </text>
          <text selectable={false} fg={role(ctx.theme, "dim")} wrapMode="none">
            {`DISPATCH ${items().length} FINDING${items().length === 1 ? "" : "S"}`}
          </text>
          <text fg={role(ctx.theme, "dim")} wrapMode="none">
            {c.dispatchSingle?.() ? "Single finding" : "Selected findings"}
          </text>
        </box>
        {!items().length ? (
          <text fg={role(ctx.theme, "dim")} wrapMode="word">
            No findings selected for dispatch.
          </text>
        ) : null}
        <Rule />
        <box id="cb-sheet-list" flexDirection="column" flexShrink={0} minHeight={0}>
          <Solid.For each={items()}>
            {(finding) => {
              const steered = () => isSteered(finding)
              return (
                <box
                  id={`cb-sheet-${finding.id}`}
                  flexDirection="column"
                  flexShrink={0}
                  border
                  borderStyle="rounded"
                  borderColor={role(ctx.theme, "line")}
                  paddingLeft={1}
                  paddingRight={1}
                  paddingTop={1}
                  paddingBottom={1}
                  marginBottom={1}
                  focusable
                  onKeyDown={activateOn(() => c.openFinding(finding.id))}
                  onMouseUp={() => c.openFinding(finding.id)}
                >
                  <box flexDirection="row" flexWrap="wrap" justifyContent="space-between" gap={1} flexShrink={0}>
                    <text selectable={false} fg={role(ctx.theme, "text")} wrapMode="word" minWidth={0} flexShrink={1}>
                      <span style={{ fg: role(ctx.theme, SEVERITY_ROLE[finding.severity]) }}>
                        {SEVERITY[finding.severity]}
                      </span>
                      {` ${finding.id}  `}
                      <b>{finding.title}</b>
                    </text>
                    <text
                      selectable={false}
                      fg={role(ctx.theme, steered() ? "focus" : "dim")}
                      wrapMode="none"
                      flexShrink={0}
                    >
                      {steered() ? "✎ My steering ▸" : "Recommended ▸"}
                    </text>
                  </box>
                  <box marginTop={1} flexShrink={0}>
                    <markdown
                      content={steered() ? finding.directive!.text : finding.proposedFix}
                      syntaxStyle={syntax()}
                      conceal
                      streaming={false}
                    />
                  </box>
                </box>
              )
            }}
          </Solid.For>
        </box>
        <Section id="cb-section-target" stateKey="dispatch:target" title="Send to">
          {/* Two side-by-side target cards: the chosen one has the hot outline. */}
          <box id="cb-sheet-target" flexDirection="row" gap={1} flexShrink={0}>
            <Solid.For each={DISPATCH_TARGETS}>
              {(target) => {
                const on = () => c.target() === target.id
                const choose = () => c.setTarget(target.id)
                return (
                  <box
                    id={`cb-sheet-target-${target.id}`}
                    flexDirection="column"
                    flexGrow={1}
                    flexBasis={0}
                    minWidth={0}
                    flexShrink={1}
                    focusable
                    border
                    borderStyle="rounded"
                    borderColor={role(ctx.theme, on() ? "hot" : "line")}
                    focusedBorderColor={role(ctx.theme, "focus")}
                    paddingLeft={1}
                    paddingRight={1}
                    onMouseUp={choose}
                    onKeyDown={activateOn(choose)}
                  >
                    <text selectable={false} fg={role(ctx.theme, "text")} wrapMode="none" truncate>
                      {on() ? <b>{`(●) ${targetLabel(c, target.id)}`}</b> : `( ) ${targetLabel(c, target.id)}`}
                    </text>
                    <text selectable={false} fg={role(ctx.theme, "dim")} wrapMode="none" truncate>
                      {target.flow}
                    </text>
                    <text selectable={false} fg={role(ctx.theme, "dim")} wrapMode="none" truncate>
                      {target.command}
                    </text>
                  </box>
                )
              }}
            </Solid.For>
          </box>
          <box flexDirection="row" marginTop={1} gap={1} flexShrink={0}>
            <text
              id="cb-sheet-model"
              selectable={false}
              fg={role(ctx.theme, "dim")}
              wrapMode="word"
              flexGrow={1}
              minWidth={0}
            >
              {`Model: ${c.targetModel?.() ?? "resolving…"}`}
            </text>
            {c.chooseModel ? (
              <Link id="cb-sheet-model-change" label="change ▸" onPress={() => c.chooseModel!()} />
            ) : null}
          </box>
          <text marginTop={1} marginBottom={1} selectable={false} fg={role(ctx.theme, "dim")} wrapMode="word">
            Unselected findings stay open in the inbox.
          </text>
        </Section>
        <Toolbar
          id="cb-sheet-actions"
          actions={[
            {
              id: "cb-sheet-cancel",
              label: "Cancel",
              icon: "×",
              tone: "navigation" as const,
              onPress: () => c.close(),
            },
            {
              id: "cb-sheet-send",
              label: `Send to ${targetLabel(c, c.target())}`,
              short: `Send ${targetLabel(c, c.target())}`,
              icon: "➜",
              primary: true,
              priority: 2,
              disabled: c.busy() || !items().length,
              onPress: () => c.send(),
            },
          ]}
        />
      </scrollbox>
    </box>
  )
}
