import { expect, test } from "bun:test"
import { connectDaemon } from "../src/hosts/opencode/connect-daemon"
import { findDaemonBinary } from "../src/adapters/driven/daemon/daemon-client"

test("an unavailable required daemon refuses startup; standalone is explicit and avoids discovery", async () => {
  let discovered = false,
    created = false
  const find = () => {
    discovered = true
    return undefined
  }
  const create = () => {
    created = true
    return { connect: async () => {}, close() {} }
  }
  expect(await connectDaemon({ daemon: false }, find, create)).toBeUndefined()
  expect(discovered).toBe(false)
  for (const options of [{ daemon: true }, { daemon: "/missing" }, { daemonPath: "/missing" }])
    await expect(connectDaemon(options, find, create)).rejects.toThrow("required")
  expect(created).toBe(false)
  await expect(connectDaemon({}, find, create)).rejects.toThrow("required")
  expect(findDaemonBinary("/missing/code-beaver-explicit-path")).toBeUndefined()
})

test("a discovered or configured daemon failure never selects fallback storage and can recover on reload", async () => {
  let closed = 0,
    fail = true
  const client = {
    connect: async () => {
      if (fail) throw new Error("offline")
    },
    close: () => {
      closed++
    },
  }
  for (const options of [{}, { daemon: true }, { daemonPath: "/daemon" }])
    await expect(
      connectDaemon(
        options,
        () => "/daemon",
        () => client,
      ),
    ).rejects.toThrow("refusing separate storage")
  expect(closed).toBe(3)
  fail = false
  expect(
    await connectDaemon(
      { daemon: true },
      () => "/daemon",
      () => client,
    ),
  ).toBe(client)
})

test("discovery prefers the shared install location, which honours CODE_BEAVER_HOME", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const path = await import("node:path")
  const { sharedDaemonPath } = await import("../src/adapters/driven/daemon/daemon-client")
  expect(sharedDaemonPath({}, "/home/u")).toBe("/home/u/.code-beaver/bin/code-beaver")
  expect(sharedDaemonPath({ CODE_BEAVER_HOME: "/opt/cb" }, "/home/u")).toBe("/opt/cb/bin/code-beaver")
  const root = mkdtempSync(path.join(tmpdir(), "cb-shared-"))
  const saved = process.env.CODE_BEAVER_HOME
  try {
    mkdirSync(path.join(root, "bin"))
    const binary = path.join(root, "bin", "code-beaver")
    writeFileSync(binary, "#!/bin/sh\n", { mode: 0o755 })
    process.env.CODE_BEAVER_HOME = root
    expect(findDaemonBinary()).toBe(binary)
  } finally {
    if (saved === undefined) delete process.env.CODE_BEAVER_HOME
    else process.env.CODE_BEAVER_HOME = saved
    rmSync(root, { recursive: true, force: true })
  }
})
