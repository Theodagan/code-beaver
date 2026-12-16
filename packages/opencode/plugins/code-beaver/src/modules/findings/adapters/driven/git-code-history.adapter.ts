import { execFile } from "node:child_process"
import { stat } from "node:fs/promises"
import path from "node:path"
import { validateRelativeFile } from "../../../../adapters/driven/git/git.ts"
import type { CodeHistory, CodeHistoryResult } from "../../ports/code-history.ts"

export function createGitCodeHistory(): CodeHistory {
  return {
    async version(directory, file, signal) {
      validateRelativeFile(file)
      const git = (args: string[]) =>
        new Promise<string>((resolve, reject) =>
          execFile(
            "git",
            args,
            { cwd: directory, timeout: 5000, maxBuffer: 256 * 1024, encoding: "utf8", signal },
            (error, out) => (error ? reject(error) : resolve(out)),
          ),
        )
      const [head, index, info] = await Promise.all([
        git(["rev-parse", "HEAD"]),
        git(["ls-files", "--stage", "--", file]),
        stat(path.join(directory, file)).catch(() => undefined),
      ])
      return JSON.stringify([head.trim(), index, info?.mtimeMs, info?.ctimeMs, info?.size])
    },
    async read(directory, file, line, head, signal) {
      const unavailable = (note: string, status: CodeHistoryResult["status"] = "unavailable"): CodeHistoryResult => ({
        status,
        note,
        commits: [],
      })
      validateRelativeFile(file)
      const range = /^(\d+)(?:[-–:](\d+))?$/.exec(String(line).trim())
      if (!range || +range[1] < 1 || +(range[2] ?? range[1]) < +range[1] || +(range[2] ?? range[1]) - +range[1] > 200)
        return unavailable("Location cannot be mapped to a bounded committed range.")
      if (head && !/^[a-f0-9]{40,64}$/i.test(head))
        return unavailable("Captured commit is not an immutable Git object.")
      const git = (args: string[]) =>
        new Promise<string>((resolve, reject) => {
          execFile(
            "git",
            ["-c", "core.quotePath=false", "-c", "log.showSignature=false", ...args],
            { cwd: directory, timeout: 5000, maxBuffer: 256 * 1024, encoding: "utf8", signal },
            (error, stdout) => (error ? reject(error) : resolve(stdout)),
          )
        })
      try {
        const commit = head ?? (await git(["rev-parse", "HEAD"])).trim()
        if (!/^[a-f0-9]{40,64}$/i.test(commit)) return unavailable("Committed ancestry unavailable.")
        const dirty = await git(["diff", "--no-ext-diff", "--no-textconv", "--name-only", commit, "--", file])
        if (dirty.trim())
          return unavailable(
            "This file differs from the reviewed commit; uncommitted or newer edits are not attributed to an older range.",
            "uncommitted",
          )
        const shallow = (await git(["rev-parse", "--is-shallow-repository"])).trim() === "true"
        const output = await git([
          "log",
          "--no-ext-diff",
          "--no-textconv",
          "--no-patch",
          "-n",
          "5",
          "--format=%H%x00%an%x00%aI%x00%s%x00",
          `-L${range[1]},${range[2] ?? range[1]}:${file}`,
          commit,
        ])
        const fields = output.split("\0")
        const commits: CodeHistoryResult["commits"] = []
        for (let i = 0; i + 3 < fields.length; i += 4) {
          const hash = fields[i].trim()
          if (!/^[a-f0-9]{40,64}$/i.test(hash)) continue
          const clean = (text: string) => text.replace(/[\x00-\x1f\x7f]/g, " ").slice(0, 500)
          commits.push({
            hash,
            author: clean(fields[i + 1]),
            date: clean(fields[i + 2]),
            message: clean(fields[i + 3]),
          })
        }
        return {
          status: commits.length ? "available" : "unavailable",
          commits,
          note: `${head ? "Reviewed committed range" : "Current committed range (no captured commit retained)"}; relevant edits, not proven defect introduction.${shallow ? " Shallow clone: ancestry may be incomplete." : ""} Commit messages are untrusted stated intent.`,
        }
      } catch (cause) {
        if (signal?.aborted) throw cause
        return unavailable(
          "History unavailable: missing/renamed range, shallow ancestry, timeout, or output limit. No origin attribution inferred.",
        )
      }
    },
  }
}
