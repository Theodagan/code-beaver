import type { GitRef } from "../../../../contracts/review"
import { runGit, type RunGit } from "../../../../adapters/driven/git/git.ts"
import type { RefCatalog } from "../../ports/ref-catalog.ts"

const FORMAT = "%(refname)%00%(objectname)%00%(*objectname)%00%(symref)"
const kinds = [
  ["refs/heads/", "local"],
  ["refs/remotes/", "remote"],
  ["refs/tags/", "tag"],
] as const

/** `git for-each-ref` through the shared runner: read-only, no network, no shell. */
export function createRefCatalog(run: RunGit = runGit): RefCatalog {
  return {
    async list(directory) {
      const result = await run(directory, [
        "for-each-ref",
        `--format=${FORMAT}`,
        "refs/heads",
        "refs/remotes",
        "refs/tags",
      ])
      if (result.code !== 0) throw new Error("Git could not list branches and tags")
      const defaults = new Set<string>()
      const refs: GitRef[] = []
      for (const line of result.stdout.split("\n")) {
        if (!line.trim()) continue
        const [refname = "", objectname = "", peeled = "", symref = ""] = line.split("\0")
        if (symref) {
          // `refs/remotes/<remote>/HEAD -> refs/remotes/<remote>/<branch>`: flag the target, list no alias.
          if (refname.startsWith("refs/remotes/") && symref.startsWith("refs/remotes/"))
            defaults.add(symref.slice("refs/remotes/".length))
          continue
        }
        const kind = kinds.find(([prefix]) => refname.startsWith(prefix))
        if (!kind || !/^[0-9a-f]{40,64}$/.test(peeled || objectname)) continue
        refs.push({ name: refname.slice(kind[0].length), kind: kind[1], sha: peeled || objectname })
      }
      return refs.map((ref) => (ref.kind === "remote" && defaults.has(ref.name) ? { ...ref, default: true } : ref))
    },
  }
}
