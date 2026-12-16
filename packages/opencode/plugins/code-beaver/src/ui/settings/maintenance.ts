import type { Context } from "@opencode/plugin/tui/context"

export interface MaintenanceRpc {
  "data.purge": (input: { sessionID: string; confirmed: true }) => Promise<unknown>
  "maintenance.inspect": (input: { sessionID: string }) => Promise<unknown>
  "maintenance.reset": (input: { sessionID: string; token: string; confirmedLegacyReset: true }) => Promise<unknown>
  "maintenance.stop-legacy": (input: {
    sessionID: string
    legacySessionID: string
    assignmentID: string
    confirmed: true
  }) => Promise<unknown>
}

export type MaintenanceAction = "jobs" | "purge" | "reset"

export const MAINTENANCE_ACTIONS: readonly { value: MaintenanceAction; label: string; description: string }[] = [
  { value: "jobs", label: "Jobs & history…", description: "Review requests, dispatches and patch records" },
  {
    value: "purge",
    label: "Purge checkout data…",
    description: "Deletes this checkout's Code Beaver records; separately confirmed",
  },
  {
    value: "reset",
    label: "Inspect / clean-reset legacy records…",
    description: "Shows inventory and active writers first",
  },
]

/** Settings → Data & maintenance: the destructive and diagnostic flows, each separately confirmed. */
export async function runMaintenance(
  ctx: Pick<Context, "ui">,
  rpc: MaintenanceRpc,
  sessionID: string,
  action: Exclude<MaintenanceAction, "jobs">,
  maintenanceError?: { message: string; at: number },
) {
  if (action === "purge") {
    const confirmed = await ctx.ui.dialog.confirm({
      title: "Purge checkout data?",
      message:
        "Permanently delete this checkout's Code Beaver findings, snapshots, directives, and job records. Source, exported reports, OpenCode conversation history, and independent Plannotator history are not deleted. This cannot be undone.",
      label: { confirm: "Purge", cancel: "Cancel" },
    })
    if (confirmed === true) await rpc["data.purge"]({ sessionID, confirmed: true })
    return
  }
  const inventory = (await rpc["maintenance.inspect"]({ sessionID })) as {
    token: string
    legacySessions: { sessionID: string; findings: number; reviews: number }[]
    activeLegacy: { sessionID: string; assignmentID: string; childSessionId: string; status: string }[]
    checkoutFindings: number
    checkoutReviews: number
    blocked: boolean
    deletionScope: string
  }
  if (inventory.blocked) {
    if (!inventory.activeLegacy.length) {
      await ctx.ui.dialog.alert({
        title: "Reset blocked by active jobs",
        message: "Inspect active review requests or recover patch attempts through Jobs & history first.",
      })
      return
    }
    const id = await ctx.ui.dialog.select({
      title: "Legacy writers block reset",
      options: inventory.activeLegacy.map((job) => ({
        title: `${job.assignmentID} · ${job.status}`,
        description: job.childSessionId,
        value: job.assignmentID,
      })),
    })
    const job = inventory.activeLegacy.find((job) => job.assignmentID === id)
    if (
      job &&
      (await ctx.ui.dialog.confirm({
        title: "Stop legacy child?",
        message: `Interrupt ${job.childSessionId}; no records are deleted by this action.`,
        label: { confirm: "Stop child", cancel: "Cancel" },
      })) === true
    )
      await rpc["maintenance.stop-legacy"]({
        sessionID,
        legacySessionID: job.sessionID,
        assignmentID: job.assignmentID,
        confirmed: true,
      })
    return
  }
  const confirmed = await ctx.ui.dialog.confirm({
    title: "Separately confirm destructive clean reset",
    message: `${inventory.deletionScope}\n\nLegacy sessions:\n${inventory.legacySessions.map((session) => `${session.sessionID}: ${session.findings} findings, ${session.reviews} reviews`).join("\n") || "None"}\n\nReplacement: ${inventory.checkoutFindings} findings, ${inventory.checkoutReviews} reviews.\n\nThis is not migration. Deleted history cannot be recovered.`,
    label: { confirm: "Permanently reset listed records", cancel: "Keep records" },
  })
  if (confirmed === true)
    await rpc["maintenance.reset"]({ sessionID, token: inventory.token, confirmedLegacyReset: true })
}
