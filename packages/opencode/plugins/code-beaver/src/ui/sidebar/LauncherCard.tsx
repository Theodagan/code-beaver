/** @jsxImportSource @opentui/solid */
// Wireframe S4 (launcher) and S5 (the launcher card while a review runs).
import { createEffect, createSignal, onCleanup, untrack } from "solid-js"
import * as Solid from "solid-js"
import type { JSX } from "@opentui/solid"
import type { BoxRenderable, InputRenderable, KeyEvent } from "@opentui/core"
import { usePlugin } from "@opencode/plugin/tui"
import { Button, Label, Link, Radio } from "../shared/Controls.tsx"
import { role } from "../shared/kit.ts"
import { clock, elapsed, LAUNCH_SCOPES, launchScopeLabel } from "../state/sidebar-model.ts"
import { rightTruncate } from "../state/grouping.ts"
import type { SidebarController } from "./types"

const RADIO_WIDTH = 18

function Spread(props: {
  id?: string
  left: string
  room: number
  tone?: "text" | "dim" | "high"
  children?: JSX.Element
}) {
  const ctx = usePlugin()
  return (
    <box id={props.id} flexDirection="row" justifyContent="space-between" gap={1} height={1} flexShrink={0}>
      <text fg={role(ctx.theme, props.tone ?? "text")} wrapMode="none" minWidth={0} flexShrink={1}>
        {rightTruncate(props.left, Math.max(1, props.room))}
      </text>
      {props.children}
    </box>
  )
}

function RangeRow(props: { controller: SidebarController; which: "from" | "to" }) {
  const ctx = usePlugin()
  const l = props.controller.launcher
  return (
    <box flexDirection="row" gap={1} height={1} flexShrink={0}>
      <text fg={role(ctx.theme, "dim")} wrapMode="none" width={4} flexShrink={0}>
        {props.which === "from" ? "From" : "To"}
      </text>
      <input
        id={`cb-range-${props.which}`}
        flexGrow={1}
        minWidth={0}
        value={l.range()[props.which]}
        placeholder={props.which === "from" ? "base ref" : "HEAD"}
        backgroundColor={role(ctx.theme, "soft")}
        focusedBackgroundColor={role(ctx.theme, "soft")}
        textColor={role(ctx.theme, "text")}
        onInput={(value) => l.setRange(props.which, value)}
      />
      <Link id={`cb-range-${props.which}-change`} label="Change ▸" onPress={() => l.changeRangeRef(props.which)} />
    </box>
  )
}

export function LauncherCard(props: {
  controller: SidebarController
  width: number
  onScopeMenu: (anchor: BoxRenderable) => void
  onMore: () => void
  embedded?: boolean
}) {
  const ctx = usePlugin()
  const c = props.controller
  const l = c.launcher
  let focusInput: InputRenderable | undefined
  createEffect(() => {
    const text = l.focus()
    if (focusInput && focusInput.value !== text) focusInput.value = text
  })
  let scopeAnchor: BoxRenderable | undefined
  return (
    <box flexDirection="column" flexShrink={0}>
      <box id="cb-launcher" flexDirection="column" flexShrink={0}>
        {c.hasResults() ? (
          <box flexDirection="row" justifyContent="flex-end" flexShrink={0}>
            {props.embedded ? (
              <Button id="cb-back-to-review" icon="←" label="Back to review" onPress={() => c.closeLauncher()} />
            ) : (
              <Link id="cb-back-to-review" tone="dim" label="Back to review ✕" onPress={() => c.closeLauncher()} />
            )}
          </box>
        ) : null}
        <box
          id="cb-scope"
          ref={(node: BoxRenderable) => (scopeAnchor = node)}
          flexDirection="row"
          justifyContent="space-between"
          gap={1}
          height={1}
          flexShrink={0}
        >
          <Link
            id="cb-scope-menu"
            tone="dim"
            label={`${launchScopeLabel(l.scope())} ▼`}
            onPress={() => scopeAnchor && props.onScopeMenu(scopeAnchor)}
          />
          {l.scope() === "range" ? null : (
            <Link
              id="cb-change-base"
              tone={l.baseLabel() === "Base unresolved" ? "high" : "dim"}
              label={rightTruncate(`↳ ${l.baseLabel().split(" · ")[0]}`, Math.max(1, props.width - 14))}
              onPress={() => l.changeBase()}
            />
          )}
        </box>
        <box flexDirection="row" gap={1} flexShrink={0}>
          <Button
            id="cb-review-in-chat"
            primary
            grow
            label="Review changes"
            disabled={c.busy() || l.preview().loading}
            onPress={() => l.start()}
          />
          <Button id="cb-launcher-more" label="•••" onPress={() => props.onMore()} />
        </box>
        {/* One row directly under the button: `✎ [ focus … ]`. A click on the icon or the input focuses it. */}
        <Solid.Show when={l.setName}>
          <input
            id="cb-review-name"
            value={l.name?.() ?? ""}
            placeholder="Review name (optional)"
            minWidth={0}
            backgroundColor={role(ctx.theme, "soft")}
            focusedBackgroundColor={role(ctx.theme, "soft")}
            textColor={role(ctx.theme, "text")}
            onInput={(value) => l.setName?.(value)}
            onKeyDown={(key) => {
              if (key.name !== "escape" && key.name !== "tab") key.stopPropagation()
            }}
          />
        </Solid.Show>
        <box
          id="cb-focus-field"
          flexDirection="row"
          gap={1}
          height={1}
          flexShrink={0}
          onMouseDown={() => focusInput?.focus()}
        >
          <text fg={role(ctx.theme, "dim")} wrapMode="none" selectable={false} flexShrink={0}>
            ✎
          </text>
          <input
            id="cb-focus"
            ref={(node: InputRenderable) => (focusInput = node)}
            flexGrow={1}
            minWidth={0}
            flexShrink={1}
            // The native input owns its text while typing; the signal only seeds it (see the effect above).
            value={untrack(() => l.focus())}
            placeholder="Focus (optional), e.g. error paths"
            backgroundColor={role(ctx.theme, "soft")}
            focusedBackgroundColor={role(ctx.theme, "soft")}
            textColor={role(ctx.theme, "text")}
            focusedTextColor={role(ctx.theme, "text")}
            placeholderColor={role(ctx.theme, "dim")}
            onInput={(value: string) => l.setFocus(value)}
            onKeyDown={(key: KeyEvent) => {
              // Typing must not reach the host's global shortcuts; Esc and Tab still leave the field.
              if (key.name !== "escape" && key.name !== "tab") key.stopPropagation()
            }}
          />
        </box>
        {l.scope() === "range" ? (
          <>
            <RangeRow controller={c} which="from" />
            <RangeRow controller={c} which="to" />
          </>
        ) : null}
        {/* No file-count strip; only a failed preview (an unresolved base, say) is worth a line. */}
        {l.preview().error ? (
          <text id="cb-launcher-error" fg={role(ctx.theme, "high")} wrapMode="word" flexShrink={0}>
            {l.preview().error}
          </text>
        ) : null}
      </box>
    </box>
  )
}

export function RunningCard(props: { controller: SidebarController; width: number; embedded?: boolean }) {
  const ctx = usePlugin()
  const c = props.controller
  const request = () => c.activeRequest()
  const [now, setNow] = createSignal(Date.now())
  createEffect(() => {
    if (!request()) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    onCleanup(() => clearInterval(timer))
  })
  const scopeLine = () => {
    const current = request()
    if (!current) return ""
    const snapshot = current.snapshot
    const files = snapshot?.changedFiles.length
    return [
      launchScopeLabel(current.scope),
      current.scope === "range" ? current.range : (snapshot?.baseRef ?? c.base()),
      files === undefined ? undefined : `${files} file${files === 1 ? "" : "s"}`,
    ]
      .filter(Boolean)
      .join(" · ")
  }
  const previous = () => {
    const review = c.review()
    if (!review) return undefined
    return `Previous review · ${clock(review.createdAt)} (${c.findings().length} open)`
  }
  return (
    <box flexDirection="column" flexShrink={0}>
      <box
        id="cb-running"
        flexDirection="column"
        border
        borderStyle="rounded"
        borderColor={role(ctx.theme, "line")}
        title={` Reviewing · ${elapsed(now() - (request()?.createdAt ?? now()))} `}
        paddingLeft={1}
        paddingRight={1}
        flexShrink={0}
        alignItems="center"
      >
        <text id="cb-running-status" fg={role(ctx.theme, "text")} wrapMode="word">
          <b>{`${c.reviewerName()} is reviewing in the chat`}</b>
        </text>
        <text fg={role(ctx.theme, "dim")} wrapMode="none">
          {rightTruncate(scopeLine(), Math.max(1, props.width - 4))}
        </text>
        <box flexDirection="row" justifyContent="space-between" width="100%" flexShrink={0}>
          {props.embedded ? (
            <Button
              id="cb-stop-review"
              label="Stop review"
              icon="■"
              disabled={c.busy()}
              onPress={() => c.stopReview()}
            />
          ) : (
            <>
              <Link id="cb-stop-review" label="Stop review" disabled={c.busy()} onPress={() => c.stopReview()} />
            </>
          )}
        </box>
      </box>
      {previous() ? (
        props.embedded ? (
          <Button id="cb-previous-review" label={previous()!} icon="←" onPress={() => c.showPrevious()} />
        ) : (
          <box
            id="cb-previous-review"
            flexDirection="row"
            justifyContent="space-between"
            height={1}
            flexShrink={0}
            onMouseUp={() => c.showPrevious()}
          >
            <text fg={role(ctx.theme, "text")} wrapMode="none">
              {rightTruncate(previous()!, Math.max(1, props.width - 2))}
            </text>
            <text fg={role(ctx.theme, "focus")} wrapMode="none">
              ▸
            </text>
          </box>
        )
      ) : null}
    </box>
  )
}
