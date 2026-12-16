# Shared dispatch kit

Plugin-owned child sessions that start the moment the user clicks, with the host's own completion notice posted into the parent chat. No model call, no queued prompt, no tool the chat agent must call.

- `createRunner({ session }).start(spec)` returns at once: `{ started, done, cancel }`. A task waits only on the concurrency gate (`createGate`, resource keys serialise same-file work).
- The child is `session.create({ parentID, agent, model, title })` then `prompt` with `delivery: "steer"` and `wait`. It shows live in the Subagents tab.
- When it settles, a `synthetic` message with `metadata.source: "subagent"` (`subagentNotice`) is posted to the parent with `resume: false`. The TUI renders it as `↳ <Agent> finished · <description>`; clicking opens the child.
- The kit keeps no durable state. The owning plugin persists task state (`canTransition` documents the allowed moves).
- Plain `.mjs`, duck-typed `session`, no `@opencode` import. Evidence for the host behaviour: `docs/plans/fire-on-click-dispatch-f1c7e2/spike-results.md`.

Tests: `node --test plugins/shared/dispatch/tests`.
