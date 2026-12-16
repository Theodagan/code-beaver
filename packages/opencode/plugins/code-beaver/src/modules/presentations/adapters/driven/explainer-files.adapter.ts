import { lstat, mkdir, open, realpath, rename, rm } from "node:fs/promises"
import { constants } from "node:fs"
import path from "node:path"
import { randomUUID } from "node:crypto"
import type { ExplainerFiles } from "../../ports/explainer-files"

async function descend(directory: string, parts: string[], create = false) {
  let current = await realpath(directory)
  for (const part of parts) {
    current = path.join(current, part)
    if (create)
      await mkdir(current).catch((error) => {
        if (error.code !== "EEXIST") throw error
      })
    const stat = await lstat(current)
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("Explainer paths must use real directories")
  }
  return current
}

export function createExplainerFiles(): ExplainerFiles {
  return {
    async read(directory, file) {
      const parts = file.split("/")
      if (
        !file ||
        path.isAbsolute(file) ||
        /[\\\0\r\n]/.test(file) ||
        parts.some((part) => !part || part === "." || part === ".." || part.toLowerCase() === ".git")
      )
        throw new Error("Explainer frames require checkout-relative source paths")
      const parent = await descend(directory, parts.slice(0, -1))
      const target = path.join(parent, parts.at(-1)!)
      const entry = await lstat(target)
      if (entry.isSymbolicLink() || !entry.isFile() || entry.size > 8 * 1024 * 1024)
        throw new Error("Unsupported explainer source file")
      const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        const stat = await handle.stat()
        if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error("Unsupported explainer source file")
        const bytes = await handle.readFile()
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
      } finally {
        await handle.close()
      }
    },
    async write(directory, name, content) {
      if (!/^CB-[0-9]+\.(html|md|excalidraw)$/.test(name)) throw new Error("Invalid explainer artifact name")
      const parent = await descend(directory, [".code-beaver", "explainers"], true)
      const temp = path.join(parent, `.${name}.${randomUUID()}.tmp`)
      const handle = await open(temp, "wx", 0o600)
      try {
        await handle.writeFile(content, "utf8")
        await handle.close()
        await rename(temp, path.join(parent, name))
      } finally {
        await handle.close().catch(() => undefined)
        await rm(temp, { force: true })
      }
      return `.code-beaver/explainers/${name}`
    },
  }
}
