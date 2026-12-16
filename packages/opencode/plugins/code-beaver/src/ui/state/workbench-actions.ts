import { createSignal } from "solid-js"
import type { Context } from "@opencode/plugin/tui/context"
import type { DispatchModel, DispatchRecord, DispatchTarget } from "../../contracts/review"
import type { createWorkspaceController } from "./workspace-controller"
import { previewResponse, reviewReceipt } from "./rpc-client.ts"
import { errorMessage } from "../shared/error-message.ts"
import { notify } from "../shared/kit.ts"
import { TARGET_LABEL } from "./dispatch-preferences.ts"

type RpcMethod = (input: unknown) => Promise<unknown>
type WorkbenchRpc = Record<
  | "review.start"
  | "review.preview"
  | "review.cancel"
  | "dispatch.send"
  | "dispatch.sendPlan"
  | "dispatch.cancel"
  | "patch.preview"
  | "patch.apply"
  | "patch.recover"
  | "finding.defer"
  | "finding.resolve"
  | "finding.check"
  | "report.export"
  | "findings.export"
  | "explain.brief",
  RpcMethod
>
type Workspace = ReturnType<typeof createWorkspaceController>

/** A dispatch-role agent as resolved from the settings response: id plus display name. */
export interface RoleAgentRef {
  /** The agent id the dispatch runs as. */
  id: string
  /** Display label; falls back to the id. */
  name?: string
}

/** The dispatch-role getters the host resolves per checkout from `settings.get`. */
export type DispatchRoles = () => {
  plan?: RoleAgentRef
  task?: RoleAgentRef
  fixNow?: RoleAgentRef
}

/** Read-only label for a dispatch record: the stored agent, else the target's legacy label. */
export const agentLabel = (agent?: string, target?: string) =>
  agent ?? (target ? (TARGET_LABEL[target] ?? target) : "agent")
const dispatchSummary = (record: DispatchRecord) => {
  if (!record.tasks) return record.status === "sent" ? "◐ Sent" : record.status
  const open = record.tasks.filter((task) => ["pending", "running", "waiting"].includes(task.state)).length
  const failed = record.tasks.filter((task) => task.state === "failed").length
  return open ? `◐ ${open} running` : failed ? `× ${failed} failed` : "✓ Done"
}
const receiptLabel = (record: Pick<DispatchRecord, "agent" | "target">) =>
  agentLabel(record.agent ?? undefined, record.target)

export interface LaunchInput {
  name?: string
  scope: "all-vs-base" | "uncommitted" | "committed-vs-base" | "range"
  range?: string
  paths?: string[]
  /** The launcher's FOCUS text. */
  instructions?: string
  /** The previewed fingerprint the user saw (rechecked at admission). */
  expectedFingerprint?: string
}

export type ActionsContext = Pick<Context, "ui"> & {
  client?: {
    session?: {
      command?: (input: { sessionID: string; name: string; text: string }) => Promise<unknown>
      prompt?: (input: { sessionID: string; text: string }) => Promise<unknown>
    }
  }
}

export function createWorkbenchActions(
  ctx: ActionsContext,
  remote: WorkbenchRpc,
  workspace: Workspace,
  roles?: DispatchRoles,
) {
  const [busy, setBusy] = createSignal(false)
  let actionScope: string | undefined
  let actionEpoch: number | undefined
  const rpc = new Proxy(remote, {
    get(target, key) {
      const method = target[key as keyof WorkbenchRpc]
      return typeof method === "function"
        ? (input: unknown) =>
            method({
              ...(actionScope ? { expectedCheckoutId: actionScope, expectedEpoch: actionEpoch } : {}),
              ...(input as object),
            })
        : method
    },
  })
  async function run<T>(operation: (sessionID: string) => Promise<T>, quiet = false): Promise<T | undefined> {
    const sessionID = workspace.sessionID()
    if (!sessionID || busy()) return undefined
    setBusy(true)
    actionScope = workspace.snapshot()?.checkoutId
    actionEpoch = workspace.snapshot()?.epoch ?? 0
    try {
      return await operation(sessionID)
    } catch (cause) {
      if (quiet) throw cause
      notify(ctx, { message: errorMessage(cause), variant: "error" })
      return undefined
    } finally {
      await workspace.refresh()
      actionScope = undefined
      actionEpoch = undefined
      setBusy(false)
    }
  }
  const unchangedSession = (sessionID: string) => {
    if (workspace.sessionID() !== sessionID) throw new Error("Session changed; action cancelled")
    if (actionScope && workspace.snapshot()?.checkoutId !== actionScope)
      throw new Error("Branch changed; action cancelled")
    if (actionEpoch !== undefined && actionEpoch !== (workspace.snapshot()?.epoch ?? 0))
      throw new Error("Checkout reset; action cancelled")
  }

  /** `review.preview`: the captured source plus per-file `+/−`, for the launcher's files line. */
  async function preview(input: Omit<LaunchInput, "instructions" | "expectedFingerprint">) {
    const sessionID = workspace.sessionID()
    if (!sessionID) throw new Error("Open a session to review")
    return previewResponse(
      await rpc["review.preview"]({
        sessionID,
        scope: input.scope,
        ...(input.range ? { range: input.range } : {}),
        ...(input.paths?.length ? { paths: input.paths } : {}),
      }),
    )
  }

  /**
   * `Review in chat ▸`: queues the review for the configured reviewer in this session.
   * Resolves to an error message for the failed card (S6), or undefined when queued.
   */
  async function review(input: LaunchInput): Promise<string | undefined> {
    const sessionID = workspace.sessionID()
    if (!sessionID || busy()) return undefined
    setBusy(true)
    actionScope = workspace.snapshot()?.checkoutId
    actionEpoch = workspace.snapshot()?.epoch ?? 0
    try {
      if (input.scope === "range" && !input.range?.trim()) return "Choose a commit or a from..to range"
      const fingerprint = input.expectedFingerprint ?? (await preview(input)).sourceFingerprint
      unchangedSession(sessionID)
      const receipt = reviewReceipt(
        await rpc["review.start"]({
          sessionID,
          actionID: crypto.randomUUID(),
          scope: input.scope,
          ...(input.range ? { range: input.range } : {}),
          ...(input.paths?.length ? { paths: input.paths } : {}),
          ...(input.instructions?.trim() ? { instructions: input.instructions.trim() } : {}),
          ...(input.name?.trim() ? { name: input.name.trim() } : {}),
          expectedFingerprint: fingerprint,
        }),
      )
      if (receipt.status === "failed") return receipt.message
      notify(ctx, {
        message: receipt.message,
        variant: ["queued", "running", "completed"].includes(receipt.status) ? "success" : "warning",
      })
      return undefined
    } catch (cause) {
      return errorMessage(cause)
    } finally {
      await workspace.refresh()
      actionScope = undefined
      actionEpoch = undefined
      setBusy(false)
    }
  }

  /**
   * Quick dispatch and the dispatch sheet's Send: posts the `code-beaver-dispatch/v1` packet in
   * this chat and runs the interactive plan handoff or a task child per finding. Pressing
   * Dispatch is the confirmation (wireframe S2);
   * pending steering is saved first and conflicting drafts block the send.
   */
  function dispatch(
    target: DispatchTarget,
    findingIds?: readonly string[],
    expected?: { checkoutId?: string; epoch: number; sessionID?: string; isCurrent?: () => boolean },
    model?: DispatchModel,
  ) {
    return run(async (sessionID) => {
      if (!(await workspace.flushDrafts())) throw new Error("Save or resolve conflicting steering before dispatch")
      await workspace.refresh()
      unchangedSession(sessionID)
      if (expected?.isCurrent && !expected.isCurrent()) throw new Error("Findings view changed; select findings again")
      if (
        expected &&
        (expected.checkoutId !== workspace.snapshot()?.checkoutId ||
          expected.epoch !== (workspace.snapshot()?.epoch ?? 0) ||
          expected.sessionID !== sessionID)
      )
        throw new Error("Dispatch scope changed; reopen the chooser")
      const expectedEpoch = workspace.snapshot()?.epoch ?? 0
      const findings = findingIds
        ? findingIds
            .map((id) => workspace.findings().find((finding) => finding.id === id))
            .filter((finding) => !!finding)
        : workspace.selectedFindings()
      if (findingIds && findings.length !== findingIds.length)
        throw new Error("A selected finding expired or is unavailable")
      if (!findings.length || findings.some((finding) => finding.state !== "open"))
        throw new Error("Select current open findings")
      // Interactive is the plan handoff by definition: it runs in this chat, not as a headless task.
      const toInteractive = target === "interactive"
      const roleAgent = (toInteractive ? roles?.().plan : roles?.().task) ?? undefined
      if (!toInteractive && !roleAgent) throw new Error("No task agent is available; refresh Settings")
      const name = roleAgent?.name ?? roleAgent?.id ?? (toInteractive ? TARGET_LABEL.interactive : TARGET_LABEL.task)
      const record = (await rpc[toInteractive ? "dispatch.sendPlan" : "dispatch.send"]({
        sessionID,
        actionID: crypto.randomUUID(),
        ...(toInteractive ? {} : { agent: roleAgent!.id }),
        ids: findings.map((finding) => finding.id),
        expectedVersions: Object.fromEntries(findings.map((finding) => [finding.id, finding.version])),
        expectedEpoch,
        ...(model ? { model } : {}),
        confirmed: true,
      })) as DispatchRecord
      const sent = record.status === "sent"
      notify(ctx, {
        message: sent
          ? toInteractive
            ? `Switched this chat to ${name} with ${findings.length} finding${findings.length === 1 ? "" : "s"}`
            : `Started ${findings.length} ${findings.length === 1 ? "fix" : "fixes"} with ${name}: each runs as its own task and reports here when it finishes`
          : (record.error ?? "The dispatch did not start; nothing was queued in the chat."),
        variant: sent ? "success" : "warning",
      })
      return { sent, count: findings.length, target, ids: findings.map((finding) => finding.id) }
    })
  }

  /**
   * Fix Now (D1/D2): one finding, immediately, through the checkout's `fixNowAgent` role
   * in this conversation. Selection stays untouched; the batch submission happens only
   * in the dispatch view. Reuses the guarded handoff transport; no automatic resend of
   * uncertain outcomes.
   */
  function fixNow(findingId: string) {
    return run(async (sessionID) => {
      if (!(await workspace.flushDrafts())) throw new Error("Save or resolve conflicting steering before fixing")
      await workspace.refresh()
      unchangedSession(sessionID)
      const finding = workspace.findings().find((item) => item.id === findingId)
      if (!finding || finding.state !== "open") throw new Error("Finding expired, closed or unavailable")
      const fixNowAgent = roles?.().fixNow
      if (!fixNowAgent) throw new Error("No Fix Now agent is available; refresh Settings")
      const name = fixNowAgent.name ?? fixNowAgent.id
      const record = (await rpc["dispatch.send"]({
        sessionID,
        actionID: crypto.randomUUID(),
        agent: fixNowAgent.id,
        ids: [findingId],
        expectedVersions: { [findingId]: finding.version },
        expectedEpoch: workspace.snapshot()?.epoch ?? 0,
        confirmed: true,
      })) as DispatchRecord
      const sent = record.status === "sent"
      notify(ctx, {
        message: sent
          ? `Fixing ${findingId} with ${name} now as its own task: the finding stays open until its implementation reports resolution`
          : (record.error ?? "Fix Now did not start; nothing was queued in the chat."),
        variant: sent ? "success" : "warning",
      })
      return { sent, findingId, implementer: fixNowAgent.id }
    })
  }

  function stopReview(requestID: string) {
    return run(async (sessionID) => {
      await workspace.refresh()
      const request = workspace.snapshot()?.reviewRequests?.find((request) => request.id === requestID)
      if (!request || !["queued", "running"].includes(request.status)) throw new Error("Review is no longer active")
      if (
        (await ctx.ui.dialog.confirm({
          title: "Stop review?",
          message: `Cancel ${request.id}: a late publication is refused. It does not interrupt this conversation (use the host's interrupt), erase retained results or mark findings fixed.`,
          label: { confirm: "Stop review", cancel: "Keep running" },
        })) !== true
      )
        return
      unchangedSession(sessionID)
      await rpc["review.cancel"]({ sessionID, requestID, confirmed: true })
    })
  }

  function patch(findingId: string) {
    return run(async (sessionID) => {
      const preview = (await rpc["patch.preview"]({ sessionID, findingId })) as {
        findingVersion: number
        diffHash: string
        diff: string
        files: { file: string; before: string; after: string }[]
      }
      if (
        (await ctx.ui.dialog.confirm({
          title: `Apply exact patch · ${findingId}`,
          message: `Checkout: ${workspace.snapshot()?.canonicalDirectory}\n\n${preview.files.map((file) => file.file).join("\n")}\n\n${preview.diff}\n\nNo staging or commit. Success records a user-accepted patch, not test verification.`,
          label: { confirm: "Apply whole patch", cancel: "Cancel" },
        })) !== true
      )
        return
      unchangedSession(sessionID)
      const result = (await rpc["patch.apply"]({
        sessionID,
        findingId,
        actionID: crypto.randomUUID(),
        expectedVersion: preview.findingVersion,
        diffHash: preview.diffHash,
        files: preview.files,
        confirmed: true,
      })) as { status: string }
      notify(ctx, { message: `Patch ${result.status}`, variant: result.status === "applied" ? "success" : "warning" })
    })
  }

  /** Document for later (§7): the modal is the confirmation; the toast shows the written path. */
  function defer(findingId: string, note?: string) {
    return run(async (sessionID) => {
      if (!(await workspace.flushDrafts())) throw new Error("Save or resolve conflicting steering before documenting")
      await workspace.refresh()
      unchangedSession(sessionID)
      const finding = workspace.findings().find((item) => item.id === findingId)
      if (!finding) throw new Error("Finding expired or unavailable")
      const result = (await rpc["finding.defer"]({
        sessionID,
        findingId,
        expectedVersion: finding.version,
        actionID: crypto.randomUUID(),
        ...(note?.trim() ? { reason: note.trim() } : {}),
        confirmed: true,
      })) as { path: string }
      notify(ctx, { message: `Documented: ${result.path}`, variant: "success" })
    })
  }

  /**
   * Manual resolution fallback: user-reported resolution is not verification
   * and never depends on a Code Beaver tool call from an agent. Immediate by
   * decision D3: no confirmation dialog, toast-only feedback (the host offers
   * no toast action callbacks, so there is no Undo affordance).
   */
  function resolve(findingId: string) {
    return run(async (sessionID) => {
      await workspace.refresh()
      unchangedSession(sessionID)
      const finding = workspace.findings().find((item) => item.id === findingId)
      if (!finding) throw new Error("Finding expired or unavailable")
      if (finding.state !== "open") throw new Error("Only an open finding can be marked resolved")
      const result = (await rpc["finding.resolve"]({
        sessionID,
        findingId,
        expectedVersion: finding.version,
        actionID: crypto.randomUUID(),
      })) as { results: { findingId: string; resolved: boolean; error?: string }[] }
      const outcome = result.results[0]
      if (outcome?.resolved)
        notify(ctx, {
          message: `${findingId} marked resolved (reported by you; not reviewer-checked)`,
          variant: "success",
        })
      else
        notify(ctx, {
          message: `Could not record resolution: ${outcome?.error ?? "unknown reason"}`,
          variant: "warning",
        })
    })
  }

  /**
   * Explain: ask the agent of this conversation to write a visual explainer for the finding
   * (call path with real code, flowchart, fix). The daemon renders it; no external viewer.
   */
  function explain(findingId: string) {
    return run(async (sessionID) => {
      unchangedSession(sessionID)
      const { brief } = (await rpc["explain.brief"]({ sessionID, findingId })) as { brief: string }
      if (!ctx.client?.session?.prompt) throw new Error("This opencode cannot queue a prompt from the panel")
      await ctx.client.session.prompt({ sessionID, text: brief })
      notify(ctx, {
        message: `Explaining ${findingId}: the agent investigates and publishes a visual explainer (Explain view, page and diagram board).`,
        variant: "info",
      })
    })
  }

  /**
   * Batch triage (D4): ignore or document the selected open findings only,
   * freezing IDs, versions and scope. Each member applies independently with
   * its current version; partial failures stay visible and failed members
   * remain selected. No agent launch happens here.
   */
  function batchTriage(kind?: "ignore" | "document") {
    return run(async (sessionID) => {
      await workspace.refresh()
      unchangedSession(sessionID)
      const selected = () =>
        workspace.findings().filter((finding) => workspace.selectedIds().has(finding.id) && finding.state === "open")
      if (!selected().length) throw new Error("Select open findings to ignore or document")
      const choice =
        kind ??
        (await ctx.ui.dialog.select<"ignore" | "document">({
          title: `Triage ${selected().length} selected finding${selected().length === 1 ? "" : "s"}`,
          options: [
            { title: "Ignore selected…", value: "ignore" },
            { title: "Document for later…", value: "document" },
          ],
        }))
      if (!choice) return
      const note = await ctx.ui.dialog.prompt({ title: `Note for the selection (${choice})`, value: "" })
      if (note === undefined) return
      // The selection froze before the dialogs; a session/branch change cancels.
      unchangedSession(sessionID)
      const before = [...workspace.selectedIds()]
      const handled = new Set<string>()
      const failed: { id: string; error: string }[] = []
      const firstPath: string[] = []
      for (const finding of selected()) {
        try {
          if (choice === "ignore") {
            await workspace.disposition(finding.id, "ignored", note.trim() || undefined)
            handled.add(finding.id)
          } else {
            const result = (await rpc["finding.defer"]({
              sessionID,
              findingId: finding.id,
              expectedVersion: finding.version,
              actionID: crypto.randomUUID(),
              ...(note.trim() ? { reason: note.trim() } : {}),
              confirmed: true,
            })) as { path: string }
            handled.add(finding.id)
            firstPath.push(result.path)
          }
        } catch (cause) {
          failed.push({ id: finding.id, error: errorMessage(cause) })
        }
      }
      // Successful handled members leave the selection; failed ones stay for a retry.
      workspace.selectFindings(before.filter((id) => !handled.has(id)))
      const detail = failed.length ? `${failed.map((item) => `${item.id} (${item.error})`).join("; ")}` : ""
      notify(ctx, {
        message: `${handled.size} ${choice === "ignore" ? "ignored" : "documented"}${
          firstPath.length && handled.size === 1 ? ` · ${firstPath[0]}` : ""
        }${failed.length ? `, ${failed.length} failed: ${detail}` : ""}`,
        variant: failed.length ? "warning" : "success",
      })
      return { handled: [...handled], failed, choice }
    })
  }

  /** `••• → Export report…`: writes the retained report under docs/reports/ server-side. */
  function exportReport(reviewId?: string) {
    return run(async (sessionID) => {
      const result = (await rpc["report.export"]({ sessionID, ...(reviewId ? { reviewId } : {}) })) as {
        path?: unknown
        language?: unknown
      }
      if (typeof result?.path !== "string") throw new Error("The server returned no export path")
      notify(ctx, {
        message: `Report exported${result.language ? ` (${String(result.language)})` : ""}: ${result.path}`,
        variant: "info",
      })
      return result.path
    })
  }

  /** The export modal's multi-select: one document for the chosen findings, in any state. */
  function exportFindings(findingIds: readonly string[]) {
    return run(async (sessionID) => {
      const ids = [...new Set(findingIds)]
      if (!ids.length) throw new Error("Select at least one finding to export")
      const result = (await rpc["findings.export"]({ sessionID, findingIds: ids })) as {
        path?: unknown
        language?: unknown
      }
      if (typeof result?.path !== "string") throw new Error("The server returned no export path")
      notify(ctx, {
        message: `${ids.length} finding${ids.length === 1 ? "" : "s"} exported${result.language ? ` (${String(result.language)})` : ""}: ${result.path}`,
        variant: "info",
      })
      return result.path
    })
  }

  function jobs() {
    return run(async (sessionID) => {
      const state = workspace.snapshot()
      const dispatches = (state?.dispatches as DispatchRecord[]) ?? []
      const requests = state?.reviewRequests ?? []
      const attempts = state?.patchAttempts ?? []
      const choice = await ctx.ui.dialog.select({
        title: "Code Beaver jobs",
        options: [
          ...dispatches.map((record) => ({
            title: `Dispatch · ${receiptLabel(record)} · ${dispatchSummary(record)}`,
            value: `dispatch:${record.id}`,
            description: record.error ?? record.ids.join(", "),
          })),
          ...requests.map((request) => ({
            title: `Review · ${request.scope} · ${request.status}`,
            value: `review:${request.id}`,
            description: request.message,
          })),
          ...attempts
            .filter((attempt) => ["applying", "uncertain"].includes(attempt.status))
            .map((attempt) => ({
              title: `Patch ${attempt.findingId} · ${attempt.status}`,
              value: `patch:${attempt.id}`,
            })),
        ],
      })
      if (!choice) return
      unchangedSession(sessionID)
      if (choice.startsWith("patch:")) {
        await rpc["patch.recover"]({ sessionID, attemptID: choice.slice(6) })
        return
      }
      if (choice.startsWith("dispatch:")) {
        const record = dispatches.find((record) => record.id === choice.slice(9))
        if (record)
          await ctx.ui.dialog.alert({
            title: `Dispatch · ${receiptLabel(record)}`,
            message: record.tasks
              ? `${record.tasks.map((task) => `${task.findingId}: ${task.state}${task.error ? ` (${task.error})` : ""}`).join("\n")}\n\nEach task runs as a child of ${record.sourceSessionId}; open it from its notice in that chat or the Subagents tab.`
              : `${record.ids.join(", ")}\nState: ${record.status}${record.error ? `\n${record.error}` : ""}\n\nPosted in ${record.sourceSessionId}; follow that conversation. No automatic resend.`,
          })
        return
      }
      const request = requests.find((request) => request.id === choice.slice(7))
      if (!request) return
      if (
        ["queued", "running", "uncertain"].includes(request.status) &&
        (await ctx.ui.dialog.confirm({
          title: "Cancel review request?",
          message: `${request.message}\n\nA late publication is refused. This does not interrupt the conversation.`,
          label: { confirm: "Cancel request", cancel: "Keep" },
        })) === true
      )
        await rpc["review.cancel"]({ sessionID, requestID: request.id, confirmed: true })
      else if (!["queued", "running", "uncertain"].includes(request.status))
        await ctx.ui.dialog.alert({ title: "Review request", message: request.message })
    })
  }

  return {
    busy,
    preview,
    review,
    dispatch,
    patch,
    defer,
    explain,
    exportReport,
    exportFindings,
    jobs,
    stopReview,
    resolve,
    fixNow,
    batchTriage,
  }
}

export type WorkbenchActions = ReturnType<typeof createWorkbenchActions>
