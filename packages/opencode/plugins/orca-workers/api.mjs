// Read-only Orca task listing for the dispatch tool's watch view. Runs exactly one command,
// `orchestration task-list [--run <id>] --json --brief`; never starts, stops, or mutates Orca work.
import { resolveOrcaExecutable, runOrcaJson } from "../shared/orca-transport.mjs"
export { resolveOrcaExecutable } from "../shared/orca-transport.mjs"

const firstString = (source, keys) => {
  for (const key of keys) {
    const value = source?.[key]
    if (typeof value === "string" && value.trim()) return value.trim()
  }
  return undefined
}

// `result` is a JSON string on settled tasks: { outcome, subject, ... } (observed 2026-11-04).
function taskSummary(raw) {
  if (typeof raw !== "string" || !raw.trim()) return undefined
  try {
    const parsed = JSON.parse(raw)
    return firstString(parsed, ["subject", "outcome"]) ?? undefined
  } catch {
    return raw.trim().slice(0, 160)
  }
}

export function normalizeTaskList(envelope) {
  if (envelope?.ok === false) {
    const message = firstString(envelope?.error ?? {}, ["message", "code"]) ?? "orca task-list failed"
    throw new Error(message)
  }
  const result = envelope?.result ?? envelope
  const rows = Array.isArray(result?.tasks) ? result.tasks : []
  return {
    ...(firstString(result, ["runId", "run_id"]) ? { runId: firstString(result, ["runId", "run_id"]) } : {}),
    tasks: rows.flatMap((row) => {
      const id = firstString(row, ["id"])
      const status = firstString(row, ["status"])
      if (!id || !status) return []
      const summary = taskSummary(row.result)
      return [{ id, title: (firstString(row, ["display_name", "task_title", "spec"]) ?? id).slice(0, 80), status, ...(summary ? { summary } : {}) }]
    }),
  }
}

export async function listOrcaTasks({ run, cwd, executable, runCommand } = {}) {
  const resolved = resolveOrcaExecutable({ executable })
  if (!resolved.ok) throw new Error(`Orca CLI unavailable: ${resolved.detail}`)
  const args = ["orchestration", "task-list", ...(run ? ["--run", run] : []), "--json", "--brief"]
  const envelope = await runOrcaJson({
    ...(runCommand ? { run: runCommand } : {}),
    command: resolved.executable,
    args,
    cwd,
    failure: "Orca task-list failed",
  })
  return normalizeTaskList(envelope)
}
