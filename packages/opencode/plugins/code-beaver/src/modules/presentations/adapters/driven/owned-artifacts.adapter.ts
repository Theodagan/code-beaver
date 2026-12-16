import { mkdtemp, lstat, readFile, realpath, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { PrepareError } from "../../../../../prepare-error.mjs"
import type { OwnedArtifacts } from "../../ports/owned-artifacts.ts"

export async function createArtifactRoot(checkoutId: string, requestId: string) {
  if (!/^[a-f0-9]{64}$/.test(checkoutId) || !/^review_[a-f0-9]{32}$/.test(requestId))
    throw new PrepareError("Invalid owned artifact identity")
  const root = await mkdtemp(path.join(os.tmpdir(), `code-beaver-${checkoutId.slice(0, 16)}-`))
  await writeFile(path.join(root, ".code-beaver-owner.json"), JSON.stringify({ checkoutId, requestId }), {
    flag: "wx",
    mode: 0o600,
  })
  return root
}

/** Only exact, marked plugin-owned temporary trees may be removed. */
export async function removeArtifactRoot(root: string, checkoutId: string, requestId: string) {
  const temp = await realpath(os.tmpdir())
  if (path.dirname(root) !== temp && path.dirname(root) !== os.tmpdir())
    throw new Error("Artifact is outside the owned temporary location")
  if (!path.basename(root).startsWith(`code-beaver-${checkoutId.slice(0, 16)}-`))
    throw new Error("Artifact name does not match checkout")
  try {
    if ((await lstat(root)).isSymbolicLink()) throw new Error("Refusing to remove a symlinked artifact root")
    const markerPath = path.join(root, ".code-beaver-owner.json")
    if ((await lstat(markerPath)).isSymbolicLink()) throw new Error("Refusing a symlinked ownership marker")
    const marker = JSON.parse(await readFile(markerPath, "utf8"))
    if (marker.checkoutId !== checkoutId || marker.requestId !== requestId)
      throw new Error("Artifact ownership marker mismatch")
    await rm(root, { recursive: true })
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause
  }
}

/** Writes a new file (`wx`, mode 0600) inside an owned artifact root. */
export async function writeArtifactFile(root: string, name: string, content: string) {
  const target = path.join(root, name)
  await writeFile(target, content, { flag: "wx", mode: 0o600 })
  return target
}

export function createOwnedArtifacts(): OwnedArtifacts {
  return { create: createArtifactRoot, writeFile: writeArtifactFile, remove: removeArtifactRoot }
}
