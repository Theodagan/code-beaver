/** @jsxImportSource @opentui/solid */
// Wireframe §5: finding detail with the fix choice (Recommended or My steering).
import { createEffect, createMemo, createSignal, untrack } from "solid-js"
import * as Solid from "solid-js"
import type { BoxRenderable, TextareaRenderable } from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { usePlugin } from "@opencode/plugin/tui"
import type { ReviewFinding } from "../../contracts/review"
import { Button, Link, Radio, SEVERITY_ROLE } from "../shared/Controls.tsx"
import { GLYPH, role, SEVERITY } from "../shared/kit.ts"
import { syntaxStyleFor } from "../shared/syntax-style.ts"
import { findingFiles } from "../state/grouping.ts"
import { lineRange } from "../state/review-presentation.ts"
import { Section } from "./Section.tsx"
import type { PanelController } from "./types"
import { fileHref, filePath, splitDir } from "../shared/file-reference.ts"
import { Toolbar, type ToolbarAction } from "../shared/Toolbar.tsx"

const FILETYPES: Record<string, string> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascript",
  json: "json",
  md: "markdown",
  py: "python",
  go: "go",
  rs: "rust",
  sh: "bash",
  zsh: "bash",
  css: "css",
  html: "html",
  yml: "yaml",
  yaml: "yaml",
  zig: "zig",
}

export function filetypeOf(file: string) {
  const extension = findingFiles(file)[0].split(".").pop()?.toLowerCase() ?? ""
  return FILETYPES[extension]
}

export function fileUrl(directory: string | undefined, file: string, line?: number | string) {
  const first = findingFiles(file)[0]
  return fileHref(filePath(directory, first), line)
}

const PATCH_LINES = 16
/** Bottom workflow actions in the requested order: Defer, Ignore, Fix Now, Dispatch. */
const BOTTOM_ACTIONS = [
  "cb-document",
  "cb-ignore",
  "cb-restore",
  "cb-fix-now",
  "cb-detail-select",
  "cb-detail-dispatch",
  "cb-apply-patch",
]

export function FindingDetail(props: { controller: PanelController; finding: ReviewFinding }) {
  const ctx = usePlugin()
  const renderer = useRenderer()
  const c = props.controller
  const f = () => props.finding
  createEffect(() => c.loadHistory?.(f().id))
  const [width, setWidth] = createSignal(80)
  const syntax = createMemo(() => syntaxStyleFor(ctx.theme, renderer))
  const index = () => c.ordered().findIndex((item) => item.id === f().id)
  const total = () => c.ordered().length
  const open = () => f().state === "open"
  const choice = () => c.fixChoice(f().id)
  const draft = () => c.draft(f().id)
  const draftStatus = () => draft()?.status
  const draftMessage = () => draft()?.message
  let area: TextareaRenderable | undefined
  createEffect(() => {
    const text = c.steeringText(f().id)
    // Saved echoes do not reset the cursor; real cross-surface changes do sync.
    if (area && !area.isDestroyed && area.plainText !== text) area.setText(text)
  })
  const patch = () =>
    f()
      .patch?.diff.split("\n")
      .filter((line) => !line.startsWith("diff ") && !line.startsWith("index "))
      .slice(0, PATCH_LINES)
      .join("\n")
  const pathParts = () => splitDir(filePath(c.directory(), f().file))
  const selected = () => c.selected().has(f().id)
  const actions = (): ToolbarAction[] => [
    {
      id: "cb-document",
      label: "Document for later…",
      short: "Defer…",
      icon: "⧖",
      disabled: c.busy() || !open(),
      onPress: () => c.document(f().id),
    },
    f().state === "ignored"
      ? {
          id: "cb-restore",
          label: "Restore",
          short: "Restore",
          icon: "✓",
          tone: "constructive" as const,
          disabled: c.busy(),
          onPress: () => c.restore(f().id),
        }
      : {
          id: "cb-ignore",
          label: "Ignore…",
          short: "Ignore…",
          icon: "×",
          tone: "destructive" as const,
          disabled: c.busy() || !open(),
          onPress: () => c.ignore(f().id),
        },
    ...(c.fixNow
      ? [
          {
            id: "cb-fix-now",
            label: "Fix Now",
            short: "Fix now",
            icon: "⚡",
            tone: "constructive" as const,
            priority: 3,
            disabled: c.busy() || !open(),
            onPress: () => c.fixNow?.(f().id),
          },
        ]
      : []),
    {
      // Selection only: the batch submission happens in the dispatch view (D1).
      id: "cb-detail-select",
      label: selected() ? "Dispatch ✓" : "Dispatch",
      short: selected() ? "Selected" : "Dispatch",
      icon: selected() ? "☑" : "☐",
      tone: "constructive" as const,
      bold: selected(),
      priority: 4,
      disabled: c.busy() || !open(),
      onPress: () => c.toggle(f().id),
    },
    ...(patch()
      ? [
          {
            id: "cb-apply-patch",
            label: "Apply patch…",
            short: "Apply…",
            icon: "✓",
            tone: "constructive" as const,
            disabled: c.busy() || !open(),
            onPress: () => c.applyPatch(f().id),
          },
        ]
      : []),
  ]
  const headerActions = (): ToolbarAction[] => [
    ...(c.showSummary
      ? [
          {
            id: "cb-back-to-review-summary",
            label: "Summary",
            short: "←",
            icon: "←",
            tone: "navigation" as const,
            priority: 5,
            disabled: c.busy(),
            onPress: () => c.showSummary?.(),
          },
        ]
      : []),
    ...(c.markResolved
      ? [
          {
            id: "cb-resolve",
            label: "Resolve",
            short: "✓",
            icon: "✓",
            tone: "constructive" as const,
            priority: 5,
            disabled: c.busy() || !open(),
            onPress: () => c.markResolved?.(f().id),
          },
        ]
      : []),
    ...(c.check
      ? [
          {
            id: "cb-check",
            label: "Check",
            short: "Check",
            icon: "↻",
            tone: "constructive" as const,
            disabled: c.busy(),
            onPress: () => c.check?.(f().id),
          },
        ]
      : []),
    ...(c.copy
      ? [
          {
            id: "cb-copy",
            label: "Copy",
            short: "Copy",
            icon: "◇",
            disabled: c.busy(),
            onPress: () => c.copy?.(f().id),
          },
        ]
      : []),
    {
      id: "cb-explain",
      label: "Explain",
      short: "Explain",
      icon: "↗",
      disabled: c.busy() || !c.canExplain(f().id),
      onPress: () => c.explain(f().id),
    },
  ]
  return (
    <box
      id="cb-finding-detail"
      flexDirection="column"
      width="100%"
      height="100%"
      minHeight={0}
      paddingTop={1}
      onSizeChange={function (this: BoxRenderable) {
        if (this.width > 0) setWidth(Math.min(this.width, Math.max(1, renderer.width - this.x)))
      }}
    >
      <box flexDirection="column" width="100%" flexShrink={0}>
        <box
          id="cb-finding-navigation"
          flexDirection="row"
          width={Math.max(1, width())}
          gap={1}
          height={1}
          flexShrink={0}
        >
          <text fg={role(ctx.theme, "dim")} wrapMode="none" truncate width={1} minWidth={0} flexGrow={1} flexShrink={1}>
            <span style={{ fg: role(ctx.theme, SEVERITY_ROLE[f().severity]) }}>
              <b>{`${SEVERITY[f().severity]} ${f().severity.toUpperCase()}`}</b>
            </span>
            {` · ${f().id}`}
          </text>
          <box flexDirection="row" gap={1} flexShrink={0}>
            <Link id="cb-prev" label="⬅" disabled={index() <= 0} onPress={() => c.prev()} />
            <text id="cb-finding-position" fg={role(ctx.theme, "text")} wrapMode="none" selectable={false}>
              <b>{`${index() + 1 || "–"} / ${total() + 1}`}</b>
            </text>
            <Link id="cb-next" label="⮕" disabled={index() < 0} onPress={() => c.next()} />
          </box>
        </box>
        <box
          id="cb-finding-heading"
          flexDirection="column"
          width={Math.max(1, width())}
          flexShrink={0}
          border={["left"]}
          borderStyle="heavy"
          borderColor={role(ctx.theme, "focus")}
          paddingLeft={1}
        >
          <text id="cb-finding-title" fg={role(ctx.theme, "text")} wrapMode="word" marginBottom={1} flexShrink={0}>
            <b>{f().title}</b>
          </text>
          <box flexDirection="row" width={Math.max(1, width() - 1)} height={1} flexShrink={0}>
            <text
              id="cb-finding-file"
              fg={role(ctx.theme, "dim")}
              wrapMode="none"
              truncate
              width={1}
              minWidth={0}
              flexGrow={1}
              flexShrink={1}
            >
              <a href={fileUrl(c.directory(), f().file, f().line)}>
                <span style={{ fg: role(ctx.theme, "dim") }}>{pathParts().dir}</span>
                <span style={{ fg: role(ctx.theme, "text") }}>{pathParts().base}</span>
                <span style={{ fg: role(ctx.theme, "focus") }}>
                  <u>{`:${lineRange(f().line)}`}</u>
                </span>
              </a>
            </text>
          </box>
        </box>
        {/* One inline row of outlined buttons: Back, Resolve, Check, Copy, Explain. */}
        <Toolbar id="cb-finding-header-actions" hints={false} reserveHint={false} actions={headerActions()} />
      </box>
      <scrollbox
        id="cb-detail-scroll"
        flexGrow={1}
        minHeight={0}
        scrollY
        scrollX={false}
        horizontalScrollbarOptions={{ height: 0 }}
      >
        {f().state !== "open" ? (
          <text fg={role(ctx.theme, "medium")} wrapMode="word">
            {f().state === "deferred" && f().deferred
              ? `Deferred · ${f().deferred!.path}`
              : f().state === "fixed"
                ? "Resolved"
                : `${f().state[0].toUpperCase()}${f().state.slice(1)}`}
          </text>
        ) : null}
        {f().context.trim() ? (
          <Section id="cb-section-context" stateKey={`${c.directory()}:${f().id}:context`} title="Context">
            <box
              id="cb-context"
              border
              borderStyle="rounded"
              borderColor={role(ctx.theme, "line")}
              backgroundColor={role(ctx.theme, "soft")}
              paddingLeft={1}
              paddingRight={1}
              flexShrink={0}
            >
              <code wrapMode="word" content={f().context} filetype={filetypeOf(f().file)} syntaxStyle={syntax()} />
            </box>
          </Section>
        ) : null}
        <Section id="cb-section-problem" stateKey={`${c.directory()}:${f().id}:problem`} title="Problem">
          <markdown streaming={false} id="cb-problem" content={f().problem} syntaxStyle={syntax()} conceal />
        </Section>
        {f().resolution ? (
          <text
            fg={role(ctx.theme, "dim")}
            wrapMode="word"
          >{`${f().resolution!.kind === "reported" ? "Reported resolved" : "Reviewer-checked resolution"} · ${f().resolution!.actor} · ${new Date(f().resolution!.at).toISOString()}`}</text>
        ) : null}
        {f().assessment ? (
          <text
            fg={role(ctx.theme, "dim")}
            wrapMode="word"
          >{`Check: ${f().assessment!.outcome} · ${f().assessment!.actor} · ${new Date(f().assessment!.at).toISOString()}${f().assessment!.explanation ? ` · ${f().assessment!.explanation}` : ""}`}</text>
        ) : null}
        {f().risks?.length ? (
          <Section id="cb-section-risks" stateKey={`${c.directory()}:${f().id}:risks`} title="Risks if left unfixed">
            <text fg={role(ctx.theme, "text")} wrapMode="word">
              {f()
                .risks!.map((risk) => `• ${risk}`)
                .join("\n")}
            </text>
          </Section>
        ) : null}
        {c.history ? (
          <Section
            id="cb-section-history"
            stateKey={`${c.directory()}:${f().id}:history`}
            title="Code history"
            titleAction={
              c.loadHistory ? (
                <Link
                  id="cb-refresh-history"
                  label="↻"
                  variant="heading"
                  disabled={c.history(f().id).loading}
                  onPress={() => c.loadHistory?.(f().id, true)}
                />
              ) : undefined
            }
          >
            {(() => {
              const entry = c.history(f().id)
              if (entry.loading)
                return (
                  <text fg={role(ctx.theme, "dim")} wrapMode="word">
                    Loading relevant Git edits…
                  </text>
                )
              return (
                <>
                  <text fg={role(ctx.theme, "dim")} wrapMode="word">
                    {entry.note ?? "History unavailable"}
                  </text>
                  {(entry.commits ?? []).map((commit) => (
                    <box flexDirection="column" flexShrink={0} marginTop={1}>
                      <text wrapMode="word" flexShrink={0}>
                        <span style={{ fg: role(ctx.theme, "text") }}>{commit.author}</span>
                        <span style={{ fg: role(ctx.theme, "dim") }}>{" · "}</span>
                        <span style={{ fg: role(ctx.theme, "dim") }}>{commit.date}</span>
                        <span style={{ fg: role(ctx.theme, "dim") }}>{" · "}</span>
                        <span style={{ fg: role(ctx.theme, "focus") }}>{commit.hash.slice(0, 10)}</span>
                      </text>
                      <text fg={role(ctx.theme, "text")} wrapMode="word" flexShrink={0}>
                        {commit.message}
                      </text>
                    </box>
                  ))}
                </>
              )
            })()}
          </Section>
        ) : null}
        {f().violation.trim() ? (
          <Section id="cb-section-violation" stateKey={`${c.directory()}:${f().id}:violation`} title="Violation">
            <markdown streaming={false} id="cb-violation" content={f().violation} syntaxStyle={syntax()} conceal />
          </Section>
        ) : null}
        <Section id="cb-section-fix" stateKey={`${c.directory()}:${f().id}:fix`} title="Fix">
          {/* Each choice sits above what it sends: the recommended fix, or the steering editor. */}
          <box id="cb-fix-choice" flexDirection="column" flexShrink={0}>
            <Radio
              id="cb-fix-recommended"
              on={choice() !== "steering"}
              label="Recommended"
              onPress={() => c.chooseFix(f().id, "recommended")}
            />
            <box paddingLeft={4} marginTop={1} marginBottom={1} flexShrink={0}>
              <markdown
                streaming={false}
                id="cb-proposed-fix"
                content={f().proposedFix}
                syntaxStyle={syntax()}
                conceal
              />
            </box>
            <Radio
              id="cb-fix-steering"
              on={choice() === "steering"}
              label="My steering"
              onPress={() => {
                c.chooseFix(f().id, "steering")
                area?.focus()
              }}
            />
          </box>
          <box paddingLeft={4} flexShrink={0} flexDirection="column">
            {open() ? (
              <box
                border
                borderStyle="rounded"
                borderColor={role(ctx.theme, "line")}
                focusedBorderColor={role(ctx.theme, "focus")}
                paddingLeft={1}
                paddingRight={1}
                flexShrink={0}
                onMouseDown={() => area?.focus()}
              >
                <textarea
                  id={`cb-steer-${f().id}`}
                  ref={(node: TextareaRenderable) => (area = node)}
                  minHeight={2}
                  maxHeight={8}
                  initialValue={untrack(() => c.steeringText(f().id))}
                  placeholder="Steer the fix… kept verbatim"
                  focusedBackgroundColor={role(ctx.theme, "soft")}
                  onContentChange={() => {
                    // Mount and programmatic syncs echo the current text; only real edits count.
                    if (area && area.plainText !== c.steeringText(f().id)) c.editSteering(f().id, area.plainText)
                  }}
                />
              </box>
            ) : (
              <text fg={role(ctx.theme, "dim")} wrapMode="word">
                {c.steeringText(f().id) || "No steering"}
              </text>
            )}
            <Solid.Show when={draftStatus()}>
              <box id="cb-draft" flexDirection="column" flexShrink={0}>
                <text fg={role(ctx.theme, draftStatus() === "conflict" ? "high" : "dim")} wrapMode="word">
                  {`Draft ${draftStatus()}${draftMessage() ? ` · ${draftMessage()}` : ""}`}
                </text>
                {draftStatus() === "conflict" || draftStatus() === "failed" ? (
                  <Toolbar
                    id="cb-draft-actions"
                    actions={[
                      ...(draftStatus() === "conflict"
                        ? [
                            {
                              id: "cb-resolve-draft",
                              label: "Compare / resolve draft",
                              short: "Resolve",
                              icon: "✓",
                              tone: "constructive" as const,
                              priority: 2,
                              onPress: () => c.resolveDraft(f().id),
                            },
                          ]
                        : []),
                      {
                        id: "cb-discard-draft",
                        label: "Discard draft",
                        short: "Discard",
                        icon: "×",
                        tone: "destructive" as const,
                        onPress: () => c.discardDraft(f().id),
                      },
                    ]}
                  />
                ) : null}
              </box>
            </Solid.Show>
          </box>
        </Section>
        {patch() ? (
          <Section id="cb-section-patch" stateKey={`${c.directory()}:${f().id}:patch`} title="Patch preview">
            <box
              id="cb-patch"
              border
              borderStyle="rounded"
              borderColor={role(ctx.theme, "line")}
              paddingLeft={1}
              paddingRight={1}
              flexShrink={0}
            >
              <code wrapMode="word" content={patch()!} filetype="diff" syntaxStyle={syntax()} />
            </box>
          </Section>
        ) : null}
      </scrollbox>
      <Toolbar
        id="cb-finding-toolbar"
        actions={BOTTOM_ACTIONS.flatMap((id) => actions().filter((action) => action.id === id))}
      />
    </box>
  )
}
