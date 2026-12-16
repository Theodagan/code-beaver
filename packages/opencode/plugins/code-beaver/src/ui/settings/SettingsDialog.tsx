/** @jsxImportSource @opentui/solid */
// Wireframe §8: one bordered modal built from Label, Radio, Link and Button.
import { Section } from "../panel/Section.tsx"
import { headingColor } from "../shared/syntax-style.ts"
import { useRenderer } from "@opentui/solid"
import { createSignal } from "solid-js"
import * as Solid from "solid-js"
import { usePlugin } from "@opencode/plugin/tui"
import type { DispatchTarget, CheckoutSettings, GitRef } from "../../contracts/review"
import { activateOn, Button, Link, RadioGroup } from "../shared/Controls.tsx"
import { GLYPH, notify, role } from "../shared/kit.ts"
import { errorMessage } from "../shared/error-message.ts"
import { showDialog, type DialogContext } from "../dialogs/show.tsx"
import { pickBase } from "../dialogs/BasePicker.tsx"
import { TARGET_LABEL } from "../state/dispatch-preferences.ts"
import { MAINTENANCE_ACTIONS, type MaintenanceAction } from "./maintenance.ts"
import type { SettingsResponse } from "../state/rpc-client.ts"
import { deadline } from "../../contracts/review-policy.ts"

/** A settings-backed agent role; `""` means unset and resolves to the dynamic fallback. */
export type SettingsRoleKey = "reviewer" | "planAgent" | "taskAgent" | "fixNowAgent"
/** The settings field and the resolved role id each picker key maps to. */
const ROLE_FIELDS: Record<SettingsRoleKey, { field: keyof CheckoutSettings; role: "reviewer" | "plan" | "task" | "fixNow" }> = {
  reviewer: { field: "reviewerId", role: "reviewer" },
  planAgent: { field: "planAgent", role: "plan" },
  taskAgent: { field: "taskAgent", role: "task" },
  fixNowAgent: { field: "fixNowAgent", role: "fixNow" },
}
const ROLE_LABEL: Record<"planAgent" | "taskAgent", string> = {
  planAgent: "Plan agent",
  taskAgent: "Task agent",
}

export interface SettingsDraft {
  findingRetentionDays?: number
  reviewDissolveDays?: number
  /** Each agent role; `""` means unset and sends an empty-string reset to the server. */
  reviewerId: string
  planAgent: string
  taskAgent: string
  fixNowAgent: string
  base: string
  /** The dispatch mode default, not an agent id. */
  target: DispatchTarget
  mascot: boolean
  motion: boolean
  reportLanguage: NonNullable<CheckoutSettings["reportLanguage"]>
  /** Restricts the dispatch sheet's model picker to these provider IDs; empty means every provider. */
  dispatchModelProviders: string[]
}

type Outcome =
  | {
      kind: "reviewer" | "planAgent" | "taskAgent" | "fixNowAgent" | "base" | "apply" | "retention" | "dissolution" | "dispatchModels"
      draft: SettingsDraft
    }
  | { kind: "maintenance"; action: MaintenanceAction; draft: SettingsDraft }

const LABEL_WIDTH = 16
const TARGETS: readonly { value: DispatchTarget; label: string }[] = [
  { value: "interactive", label: TARGET_LABEL.interactive },
  { value: "task", label: TARGET_LABEL.task },
]
const ON_OFF = [
  { value: "on", label: "On" },
  { value: "off", label: "Off" },
] as const

const LANGUAGES: readonly { value: NonNullable<CheckoutSettings["reportLanguage"]>; label: string }[] = [
  { value: "english", label: "English" },
  { value: "french", label: "Français" },
]

function Row(props: { label: string; value: string; id: string; onChange: () => void }) {
  const ctx = usePlugin()
  return (
    <box flexDirection="row" height={3} alignItems="center" flexShrink={0} gap={1}>
      <box flexDirection="column" flexGrow={1} minWidth={0}>
        <text fg={role(ctx.theme, "text")} wrapMode="none">
          <b>{props.label}</b>
        </text>
        <text fg={role(ctx.theme, "dim")} wrapMode="word">
          {props.value}
        </text>
      </box>
      <Button id={props.id} label="Change ▸" onPress={props.onChange} />
    </box>
  )
}

export function SettingsDialog(props: {
  draft: SettingsDraft
  /** Resolved label for a role row: the agent's name, else the dynamic fallback. */
  roleLabel: (role: SettingsRoleKey, chosen: string) => string
  baseLabel: (base: string) => string
  baseError?: string
  maintenance?: boolean
  onOutcome: (outcome: Outcome) => void
  onClose: () => void
}) {
  const ctx = usePlugin()
  const renderer = useRenderer()
  const [target, setTarget] = createSignal(props.draft.target)
  const [motion, setMotion] = createSignal(props.draft.motion)
  const [reportLanguage, setReportLanguage] = createSignal(props.draft.reportLanguage)
  const [maintenance, setMaintenance] = createSignal(!!props.maintenance)
  const draft = (): SettingsDraft => ({
    ...props.draft,
    target: target(),
    mascot: props.draft.mascot,
    motion: motion(),
    reportLanguage: reportLanguage(),
  })
  return (
    <box
      id="cb-settings"
      flexDirection="column"
      border
      borderStyle="rounded"
      borderColor={role(ctx.theme, "line")}
      paddingTop={1}
      paddingBottom={1}
      paddingLeft={1}
      paddingRight={1}
      flexShrink={0}
    >
      <text fg={role(ctx.theme, "text")} marginBottom={1}>
        <b>Code Beaver settings</b>
      </text>
      <scrollbox
        id="cb-settings-body"
        height={Math.max(8, Math.min(31, renderer.height - 12))}
        minHeight={0}
        scrollY
        scrollX={false}
        horizontalScrollbarOptions={{ height: 0 }}
      >
        <Section id="cb-settings-section-review" stateKey="settings:review" title="Review" compact>
          <Row
            id="cb-settings-reviewer"
            label="Reviewer"
            value={props.roleLabel("reviewer", props.draft.reviewerId)}
            onChange={() => props.onOutcome({ kind: "reviewer", draft: draft() })}
          />
          <Row
            id="cb-settings-base"
            label="Base"
            value={props.baseLabel(props.draft.base)}
            onChange={() => props.onOutcome({ kind: "base", draft: draft() })}
          />
          {props.baseError ? (
            <text fg={role(ctx.theme, "high")} wrapMode="word">
              {props.baseError}
            </text>
          ) : null}
        </Section>
        <box height={1} />
        <Section
          id="cb-settings-section-retention"
          stateKey="settings:retention"
          title="Retention & review views"
          compact
        >
          <Row
            id="cb-settings-retention"
            label="Finding retention"
            value={`${props.draft.findingRetentionDays ?? 30} days`}
            onChange={() => props.onOutcome({ kind: "retention", draft: draft() })}
          />
          <Row
            id="cb-settings-dissolution"
            label="Auto-dissolve reviews"
            value={`${props.draft.reviewDissolveDays ?? 15} days`}
            onChange={() => props.onOutcome({ kind: "dissolution", draft: draft() })}
          />
          <text fg={role(ctx.theme, "dim")} wrapMode="word">
            Changes apply to future reviews/occurrences only. Dissolving hides a view, never its findings. Evidence can
            expire before a view dissolves.
          </text>
        </Section>
        <box height={1} />
        <Section id="cb-settings-section-dispatch" stateKey="settings:dispatch" title="Dispatch" compact>
          <box flexDirection="row" flexShrink={0} gap={1}>
            <text fg={role(ctx.theme, "text")} wrapMode="none" width={LABEL_WIDTH} flexShrink={0}>
              Default target
            </text>
            <RadioGroup
              id="cb-settings-target"
              options={TARGETS}
              value={target()}
              onChange={(value) => setTarget(value)}
            />
          </box>
          <Row
            id="cb-settings-plan-agent"
            label="Plan agent"
            value={props.roleLabel("planAgent", props.draft.planAgent)}
            onChange={() => props.onOutcome({ kind: "planAgent", draft: draft() })}
          />
          <Row
            id="cb-settings-task-agent"
            label="Task agent"
            value={props.roleLabel("taskAgent", props.draft.taskAgent)}
            onChange={() => props.onOutcome({ kind: "taskAgent", draft: draft() })}
          />
          <Row
            id="cb-settings-fixnow-agent"
            label="Fix Now with"
            value={props.roleLabel("fixNowAgent", props.draft.fixNowAgent)}
            onChange={() => props.onOutcome({ kind: "fixNowAgent", draft: draft() })}
          />
          <Row
            id="cb-settings-dispatch-models"
            label="Model providers"
            value={
              props.draft.dispatchModelProviders.length
                ? `${props.draft.dispatchModelProviders.length} chosen for the picker`
                : "All providers shown in the picker"
            }
            onChange={() => props.onOutcome({ kind: "dispatchModels", draft: draft() })}
          />
        </Section>
        <box height={1} />
        <Section id="cb-settings-section-display" stateKey="settings:display" title="Display" compact>
          <Solid.For
            each={
              [
                { id: "motion", label: "Animation", value: motion, set: setMotion },
              ] as const
            }
          >
            {(item) => (
              <box flexDirection="row" flexShrink={0} gap={1}>
                <text fg={role(ctx.theme, "text")} wrapMode="none" width={LABEL_WIDTH} flexShrink={0}>
                  {item.label}
                </text>
                <RadioGroup
                  id={`cb-settings-${item.id}`}
                  options={ON_OFF}
                  value={item.value() ? "on" : "off"}
                  onChange={(value) => item.set(value === "on")}
                />
              </box>
            )}
          </Solid.For>
        </Section>
        <box height={1} />
        <Section id="cb-settings-section-report" stateKey="settings:report" title="Export" compact>
          <box flexDirection="row" flexShrink={0} gap={1}>
            <text fg={role(ctx.theme, "text")} wrapMode="none" width={LABEL_WIDTH} flexShrink={0}>
              Report language
            </text>
            <RadioGroup
              id="cb-settings-report-language"
              options={LANGUAGES}
              value={reportLanguage()}
              onChange={(value) => setReportLanguage(value)}
            />
          </box>
        </Section>
        <box height={1} />
        <box
          id="cb-settings-maintenance"
          height={1}
          flexShrink={0}
          focusable
          onMouseUp={() => setMaintenance((open) => !open)}
          onKeyDown={activateOn(() => setMaintenance((open) => !open))}
        >
          <text fg={headingColor(ctx.theme)} wrapMode="none" selectable={false}>
            {`${maintenance() ? GLYPH.open : GLYPH.closed} Data & maintenance`}
          </text>
        </box>
        {maintenance() ? (
          <box flexDirection="column" paddingLeft={2} flexShrink={0}>
            <Solid.For each={MAINTENANCE_ACTIONS}>
              {(item) => (
                <Link
                  id={`cb-settings-${item.value}`}
                  label={item.label}
                  tone={item.value === "purge" || item.value === "reset" ? "high" : "focus"}
                  onPress={() => props.onOutcome({ kind: "maintenance", action: item.value, draft: draft() })}
                />
              )}
            </Solid.For>
          </box>
        ) : null}
      </scrollbox>
      <box flexDirection="row" justifyContent="flex-end" gap={1} marginTop={1} flexShrink={0}>
        <Button id="cb-settings-close" label="Close" tone="navigation" onPress={props.onClose} />
        <Button
          id="cb-settings-apply"
          primary
          label="Apply"
          onPress={() => props.onOutcome({ kind: "apply", draft: draft() })}
        />
      </box>
    </box>
  )
}

export interface SettingsDeps {
  load: () => Promise<SettingsResponse>
  refs: () => Promise<GitRef[]>
  defaultTarget: () => DispatchTarget
  /** settings.update (roles, base, display) plus the client-side dispatch mode default. */
  save: (draft: SettingsDraft, loaded: SettingsResponse) => Promise<void>
  maintenance: (action: MaintenanceAction, loaded: SettingsResponse) => Promise<void>
  /** Every provider the host knows about, for the model-provider curation picker. */
  providers: () => Promise<{ id: string; name: string }[]>
}

/** Opens §8. Change ▸ rows leave the modal for their picker and come back with the draft kept. */
export async function openSettingsDialog(ctx: DialogContext, deps: SettingsDeps) {
  let loaded: SettingsResponse
  let refs: GitRef[] = []
  try {
    loaded = await deps.load()
    refs = await deps.refs().catch(() => [])
  } catch (cause) {
    notify(ctx, { message: errorMessage(cause), variant: "error" })
    return
  }
  const agentName = (id?: string) => loaded.agents.find((agent) => agent.id === id)?.name ?? id
  /** Row label: the stored agent's name, else the role's resolved fallback. */
  const roleLabel = (role: SettingsRoleKey, chosen: string) => {
    const selected = loaded.agents.find((agent) => agent.id === chosen)
    if (selected && (role === "taskAgent" || role === "fixNowAgent" || ["primary", "all"].includes(selected.mode)))
      return agentName(chosen) ?? chosen
    const fallback = agentName((loaded.fallbacks ?? loaded.roles)?.[ROLE_FIELDS[role].role])
    return fallback ? `Default · ${fallback}` : "Default · automatic fallback"
  }
  /** The role picker: a Default reset (empty string) plus every eligible visible agent. */
  const pickRole = async (role: SettingsRoleKey, current: string) => {
    const { role: resolvedRole } = ROLE_FIELDS[role]
    // Plan and the reviewer switch the user's chat, so only primary/all agents qualify.
    const eligible =
      role === "taskAgent" || role === "fixNowAgent"
        ? loaded.agents
        : loaded.agents.filter((agent) => agent.mode === "primary" || agent.mode === "all")
    const fallbackName = agentName((loaded.fallbacks ?? loaded.roles)?.[resolvedRole]) ?? "automatic fallback"
    const options = [
      { title: `Default · ${fallbackName}`, value: "" },
      ...eligible.map((agent) => ({
        title: agent.name || agent.id,
        description: agent.edits ? undefined : `${agent.mode || "agent"} · read-only`,
        value: agent.id,
      })),
    ]
    return ctx.ui.dialog.select({
      title: role === "reviewer" ? "Reviewer" : role === "fixNowAgent" ? "Fix Now agent" : ROLE_LABEL[role],
      ...(current ? { current } : {}),
      options,
    })
  }
  let draft: SettingsDraft = {
    reviewerId: loaded.settings.reviewerId ?? "",
    planAgent: loaded.settings.planAgent ?? "",
    taskAgent: loaded.settings.taskAgent ?? "",
    fixNowAgent: loaded.settings.fixNowAgent ?? "",
    base: loaded.settings.base ?? "",
    target: deps.defaultTarget(),
    mascot: loaded.settings.display?.mascot !== false,
    motion: loaded.settings.display?.motion !== false,
    reportLanguage: loaded.settings.reportLanguage ?? "english",
    findingRetentionDays: loaded.settings.findingRetentionDays ?? 30,
    reviewDissolveDays: loaded.settings.reviewDissolveDays ?? 15,
    dispatchModelProviders: [...(loaded.settings.dispatchModelProviders ?? [])],
  }
  const baseLabel = (base: string) => {
    const name = base || loaded.resolvedBase || ""
    const sha = refs.find((ref) => ref.name === name)?.sha
    if (!name) return "Repository default"
    return `${name}${sha ? ` · ${sha.slice(0, 7)}` : ""}${base ? "" : " (default)"}`
  }
  let maintenanceOpen = false
  while (true) {
    const outcome = await showDialog<Outcome>(ctx, (done) => (
      <SettingsDialog
        draft={draft}
        roleLabel={roleLabel}
        baseLabel={baseLabel}
        baseError={draft.base === (loaded.settings.base ?? "") ? loaded.baseError : undefined}
        maintenance={maintenanceOpen}
        onOutcome={(value) => done(value)}
        onClose={() => done(undefined)}
      />
    ))
    if (!outcome) return
    draft = outcome.draft
    if (outcome.kind === "retention" || outcome.kind === "dissolution") {
      const key = outcome.kind === "retention" ? "findingRetentionDays" : "reviewDissolveDays"
      let value = String(draft[key] ?? (key === "findingRetentionDays" ? 30 : 15))
      while (true) {
        const entered = await ctx.ui.dialog.prompt({
          title: key === "findingRetentionDays" ? "Finding retention (days)" : "Auto-dissolve reviews (days)",
          value,
        })
        if (entered === undefined) break
        value = entered
        try {
          const days = Number(entered)
          deadline(Date.now(), days)
          draft = { ...draft, [key]: days }
          break
        } catch (cause) {
          notify(ctx, { message: errorMessage(cause), variant: "error" })
        }
      }
      continue
    }
    if (
      outcome.kind === "reviewer" ||
      outcome.kind === "planAgent" ||
      outcome.kind === "taskAgent" ||
      outcome.kind === "fixNowAgent"
    ) {
      // "" is a real value here (an explicit unset); only a dialog cancel (undefined) keeps the draft.
      const key = outcome.kind === "reviewer" ? "reviewerId" : outcome.kind
      const picked = await pickRole(outcome.kind, draft[key])
      if (picked !== undefined) draft = { ...draft, [key]: picked }
      continue
    }
    if (outcome.kind === "base") {
      const base = await pickBase(ctx, { refs, current: draft.base })
      if (base) draft = { ...draft, base }
      continue
    }
    if (outcome.kind === "dispatchModels") {
      const providers = await deps.providers().catch(() => [])
      const selected = new Set(draft.dispatchModelProviders)
      while (true) {
        const choice = await ctx.ui.dialog.select<{ kind: "all" | "done" } | { kind: "provider"; id: string }>({
          title: `${providers.length} known provider${providers.length === 1 ? "" : "s"}`,
          options: [
            {
              title: selected.size ? `Done · ${selected.size} chosen` : "All providers (no restriction)",
              value: { kind: "done" },
            },
            ...(selected.size ? [{ title: "Clear choice (all providers)", value: { kind: "all" as const } }] : []),
            ...providers.map((provider) => ({
              title: `${selected.has(provider.id) ? "[x]" : "[ ]"} ${provider.name}`,
              value: { kind: "provider" as const, id: provider.id },
            })),
          ],
        })
        if (!choice || choice.kind === "done") break
        if (choice.kind === "provider") {
          if (selected.has(choice.id)) selected.delete(choice.id)
          else selected.add(choice.id)
        } else selected.clear()
      }
      draft = { ...draft, dispatchModelProviders: [...selected] }
      continue
    }
    if (outcome.kind === "maintenance") {
      maintenanceOpen = true
      try {
        await deps.maintenance(outcome.action, loaded)
      } catch (cause) {
        notify(ctx, { message: errorMessage(cause), variant: "error" })
      }
      return
    }
    try {
      await deps.save(draft, loaded)
    } catch (cause) {
      notify(ctx, { message: errorMessage(cause), variant: "error" })
      continue
    }
    return
  }
}
