import { realpath } from "node:fs/promises"
import { validatedHandlers } from "./rpc-contract.mjs"

export async function harness() {
  const directory = await realpath(process.cwd())
  const values = new Map(),
    sessions = new Map(),
    messages = new Map(),
    definitions = new Map(),
    rpcs = new Map(),
    hooks = new Map(),
    commands = new Map(),
    stores = new Map()
  const agents = [
    {
      id: "Sherlock",
      name: "Sherlock",
      mode: "primary",
      hidden: false,
      permissions: [{ action: "edit", resource: "*", effect: "deny" }],
    },
    {
      id: "build",
      name: "Build",
      mode: "primary",
      hidden: false,
      permissions: [{ action: "edit", resource: "*", effect: "allow" }],
    },
  ]
  let time = 1000,
    promptCount = 0
  const registrations = []
  const rpc = (definition) =>
    new Proxy(
      {},
      {
        get: (_, method) =>
          method === "events"
            ? { on: () => () => {} }
            : (input) =>
                rpcs.get(definition.id)[method](input, {
                  error: (_, message) => {
                    throw new Error(message)
                  },
                }),
      },
    )
  rpc.register = async (def, handlers) => {
    rpcs.set(def.id, validatedHandlers(def, handlers))
    return { events: { emit: async () => {} }, dispose: async () => rpcs.delete(def.id) }
  }
  const storage = (id) => {
    if (!stores.has(id)) stores.set(id, new Map())
    const data = stores.get(id)
    return {
      get: async (k) => structuredClone(data.get(k)),
      set: async (k, v) => data.set(k, structuredClone(v)),
      remove: async (k) => data.delete(k),
      scan: async ({ prefix, after }) => ({
        entries: [...data]
          .filter(([key]) => key.startsWith(prefix) && (!after || key > after))
          .map(([key, value]) => ({ key, value })),
      }),
    }
  }
  const ctx = {
    location: { directory },
    options: {},
    rpc,
    agent: {
      list: async () => ({ location: { directory }, data: structuredClone(agents) }),
      transform: async () => ({ dispose: async () => {} }),
    },
    tool: {
      transform: async (apply) => {
        apply({ add: (tool) => definitions.set(tool.name, tool) })
        return { dispose: async () => {} }
      },
    },
    command: {
      transform: async (apply) => {
        apply({ add: (c) => commands.set(c.name, c) })
        return { dispose: async () => {} }
      },
    },
    session: {
      get: async ({ sessionID }) => {
        const s = sessions.get(sessionID)
        if (!s) throw Object.assign(Error("missing"), { code: "SESSION_NOT_FOUND" })
        return structuredClone(s)
      },
      create: async (input) => {
        sessions.set(input.id, input)
        return input
      },
      context: async ({ sessionID }) => structuredClone(messages.get(sessionID) ?? []),
      hook: async (name, fn) => {
        hooks.set(name, fn)
        return { dispose: async () => hooks.delete(name) }
      },
      switchAgent: async ({ sessionID, agent }) => {
        sessions.get(sessionID).agent = agent
      },
      prompt: async (input) => {
        promptCount++
        await hooks.get("prompt")?.({ sessionID: input.sessionID })
        const list = messages.get(input.sessionID) ?? []
        list.push({ id: input.id, type: "user", text: input.text, time: { created: time } })
        messages.set(input.sessionID, list)
        return { id: input.id }
      },
    },
    event: {
      subscribe: ({ signal }) => ({
        async *[Symbol.asyncIterator]() {
          if (signal.aborted) return
          await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }))
        },
      }),
    },
  }
  const sid = "ses_test"
  sessions.set(sid, { id: sid, agent: "Sherlock", location: { directory } })
  return {
    ctx,
    sid,
    directory,
    agents,
    sessions,
    messages,
    definitions,
    hooks,
    commands,
    stores,
    now: () => time,
    advance: (n) => {
      time += n
    },
    prompts: () => promptCount,
    async load(plugin) {
      const cleanup = await plugin.setup({ ...ctx, storage: storage(plugin.id) })
      registrations.push(cleanup)
      return cleanup
    },
    call: (id, method, input) =>
      rpcs.get(id)[method](
        { sessionID: sid, ...input },
        {
          error: (_, message) => {
            throw new Error(message)
          },
        },
      ),
    async close() {
      for (const f of registrations.reverse()) await f()
    },
  }
}
