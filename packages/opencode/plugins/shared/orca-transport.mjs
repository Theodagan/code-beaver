// Shared subprocess/Orca CLI transport for plugins that shell out to `orca`.
// Owns only process execution, CLI failure-detail extraction, and JSON parsing;
// domain adapters keep their own validation, argument shapes, and error wording.

import { execFile } from "node:child_process"

export function execute(command, args, options) {
  return new Promise((resolve, reject) => {
    execFile(command, args, options, (error, stdout, stderr) => {
      if (error) {
        error.stdout = stdout
        error.stderr = stderr
        reject(error)
        return
      }
      resolve({ stdout, stderr })
    })
  })
}

export function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`
}

// Runs one `orca` invocation and returns its parsed JSON envelope. A process failure
// surfaces the CLI's stderr (or message) under the caller's failure prefix; stdout that
// does not parse reuses the caller's parse-failure wording. `run` is injectable so tests
// can stub the process without reaching into this module.
export async function runOrcaJson({ run = execute, command, args, cwd, failure, parseFailure }) {
  let output
  try {
    output = await run(command, args, { cwd, encoding: "utf8" })
  } catch (error) {
    const detail = String(error?.stderr || error?.message || error).trim()
    throw new Error(detail ? `${failure}: ${detail}` : failure)
  }
  try {
    return JSON.parse(output?.stdout)
  } catch {
    throw new Error(parseFailure ?? `${failure}: invalid CLI response`)
  }
}

// Which Orca CLI to run, per the installed Orca skill's rules. This resolver is
// shared by read-only adapters and the supervised worker transport:
//   explicit override, ORCA_CLI_COMMAND, ORCA_DEV_REPO_ROOT -> "orca-dev",
//   Linux outside an Orca-managed terminal -> "orca-ide", otherwise "orca".
export function resolveOrcaExecutable({ executable, env = process.env, platform = process.platform } = {}) {
  if (executable !== undefined) {
    if (typeof executable !== "string" || !executable.trim())
      return { ok: false, reason: "executable-invalid", detail: "explicit executable override must be a non-empty string" }
    return { ok: true, executable, source: "explicit" }
  }
  const fromEnv = (name) => (typeof env?.[name] === "string" && env[name].trim() ? env[name].trim() : undefined)
  const cliCommand = fromEnv("ORCA_CLI_COMMAND")
  if (cliCommand) return { ok: true, executable: cliCommand, source: "env" }
  if (fromEnv("ORCA_DEV_REPO_ROOT")) return { ok: true, executable: "orca-dev", source: "dev-repo" }
  if (platform === "linux" && !env?.ORCA_TERMINAL_HANDLE) return { ok: true, executable: "orca-ide", source: "linux-unmanaged" }
  return { ok: true, executable: "orca", source: "default" }
}
