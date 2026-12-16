import { realpath } from "node:fs/promises"
import path from "node:path"
import { runGit } from "../../../../adapters/driven/git/git.ts"
import type { CheckoutContext } from "../../domain/checkout-state.ts"
import type { CheckoutResolver } from "../../ports/checkout-resolver.ts"

export async function sha256(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value)
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")
}

export async function checkoutContext(canonicalDirectory: string): Promise<CheckoutContext> {
  if (!canonicalDirectory || !path.isAbsolute(canonicalDirectory)) {
    throw new Error("A canonical absolute checkout directory is required")
  }
  let resolved = await realpath(canonicalDirectory)
  try {
    const root = await runGit(resolved, ["rev-parse", "--show-toplevel"])
    if (root.code === 0) resolved = await realpath(root.stdout.trim())
  } catch {
    // Non-Git locations can still inspect settings. Review capture will report
    // its precise Git limitation; never merge them into a guessed repository.
  }
  let scope = "non-git"
  try {
    const branch = await runGit(resolved, ["symbolic-ref", "--quiet", "HEAD"])
    if (branch.code === 0) scope = branch.stdout.trim()
    else {
      const commit = await runGit(resolved, ["rev-parse", "HEAD"])
      if (commit.code === 0) scope = `detached:${commit.stdout.trim()}`
    }
  } catch {
    // Preserve a path-scoped context for non-Git locations.
  }
  return {
    canonicalDirectory: resolved,
    checkoutId: await sha256(`${resolved}\0${scope}`),
    scopeRef: scope,
  }
}

/** Branch-local finding store identity. Worktrees remain isolated by their canonical path. */
export async function sessionCheckoutContext(canonicalDirectory: string, sessionID: string): Promise<CheckoutContext> {
  if (!sessionID) throw new Error("A session id is required to scope Code Beaver state")
  return checkoutContext(canonicalDirectory)
}

export function createCheckoutResolver(): CheckoutResolver {
  return { resolve: checkoutContext }
}
