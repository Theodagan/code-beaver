// A connection to the Code Beaver daemon (`code-beaver`, Rust): newline-delimited JSON-RPC over
// its Unix socket. The daemon stores every checkout document, so this plugin, the Orca plugin and
// the CLI share one pool of findings. Reconnects (restarting the daemon) after a drop.
import { execFile } from "node:child_process"
import { accessSync, constants, statSync } from "node:fs"
import { createConnection, type Socket } from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void }
export type DaemonEvent = { method: string; params: unknown }

function executable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK)
    return statSync(file).isFile()
  } catch {
    return false
  }
}

/**
 * The shared daemon location the installer writes and every Code Beaver client looks at first:
 * `$CODE_BEAVER_HOME/bin/code-beaver`, by default `~/.code-beaver/bin/code-beaver`. One binary,
 * whichever plugin starts it, so OpenCode and Orca always run the same daemon.
 */
export function sharedDaemonPath(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  return path.join(env.CODE_BEAVER_HOME || path.join(home, ".code-beaver"), "bin", "code-beaver")
}

/**
 * The `code-beaver` binary: the `daemonPath` plugin option, then the shared install location,
 * then PATH and the usual install folders, then a build of this repository (packages/opencode
 * sits next to the Rust workspace).
 */
export function findDaemonBinary(configured?: unknown): string | undefined {
  if (typeof configured === "string" && configured.trim())
    return executable(configured.trim()) ? configured.trim() : undefined
  const here = path.dirname(fileURLToPath(import.meta.url))
  const repo = path.resolve(here, "../../../../../../../..")
  const home = os.homedir()
  return [
    sharedDaemonPath(),
    ...(process.env.PATH ?? "").split(path.delimiter).map((dir) => (dir ? path.join(dir, "code-beaver") : "")),
    path.join(home, ".cargo", "bin", "code-beaver"),
    "/opt/homebrew/bin/code-beaver",
    "/usr/local/bin/code-beaver",
    path.join(repo, "packages", "orca", "bin", "code-beaver"),
    path.join(repo, "target", "release", "code-beaver"),
  ].find((file) => file && executable(file))
}

export class DaemonClient {
  private socket: Socket | null = null
  private connecting: Promise<Socket> | null = null
  private next = 1
  private pending = new Map<number, Pending>()
  private buffer = ""
  private listeners = new Set<(event: DaemonEvent) => void>()
  private connectionListeners = new Set<(connected: boolean) => void>()
  private closed = false
  private binary: string
  constructor(binary: string) {
    this.binary = binary
  }

  get connected(): boolean {
    return this.socket !== null
  }

  on(listener: (event: DaemonEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  onConnection(listener: (connected: boolean) => void): () => void {
    this.connectionListeners.add(listener)
    return () => this.connectionListeners.delete(listener)
  }

  private async socketPath(): Promise<string> {
    // `status` starts the daemon when nothing is listening and reports its socket.
    const out = await new Promise<string>((resolve, reject) =>
      execFile(this.binary, ["status"], { timeout: 10_000 }, (error, stdout, stderr) =>
        error ? reject(new Error(String(stderr).trim() || error.message)) : resolve(String(stdout)),
      ),
    )
    const status = JSON.parse(out) as { socket?: string }
    if (!status.socket) throw new Error("The Code Beaver daemon did not report its socket")
    return status.socket
  }

  connect(): Promise<Socket> {
    if (this.closed) return Promise.reject(new Error("The Code Beaver daemon connection is closed"))
    if (this.socket) return Promise.resolve(this.socket)
    this.connecting ??= (async () => {
      const socketPath = await this.socketPath()
      const socket = await new Promise<Socket>((resolve, reject) => {
        const s = createConnection(socketPath)
        s.once("connect", () => resolve(s))
        s.once("error", reject)
      })
      socket.setEncoding("utf8")
      socket.on("data", (chunk: string) => this.read(chunk))
      const drop = () => {
        if (this.socket !== socket) return
        this.socket = null
        for (const { reject } of this.pending.values()) reject(new Error("The Code Beaver daemon went away; try again"))
        this.pending.clear()
        for (const listener of this.connectionListeners) listener(false)
      }
      socket.on("close", drop)
      socket.on("error", drop)
      this.socket = socket
      await this.send(socket, "subscribe", {})
      for (const listener of this.connectionListeners) listener(true)
      return socket
    })().finally(() => {
      this.connecting = null
    })
    return this.connecting
  }

  private read(chunk: string) {
    this.buffer += chunk
    let newline: number
    while ((newline = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, newline)
      this.buffer = this.buffer.slice(newline + 1)
      if (!line.trim()) continue
      let message: {
        id?: number | null
        method?: string
        params?: unknown
        result?: unknown
        error?: { message: string }
      }
      try {
        message = JSON.parse(line)
      } catch {
        continue
      }
      if (message.method && message.id === undefined) {
        for (const listener of this.listeners) listener({ method: message.method, params: message.params })
        continue
      }
      const waiter = typeof message.id === "number" ? this.pending.get(message.id) : undefined
      if (!waiter) continue
      this.pending.delete(message.id as number)
      if (message.error) waiter.reject(new Error(message.error.message))
      else waiter.resolve(message.result)
    }
  }

  private send(socket: Socket, method: string, params: unknown): Promise<unknown> {
    const id = this.next++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      socket.write(`${JSON.stringify({ id, method, params })}\n`)
    })
  }

  async call<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const socket = await this.connect()
    return (await this.send(socket, method, params)) as T
  }

  close() {
    this.closed = true
    this.socket?.destroy()
    this.socket = null
  }
}
