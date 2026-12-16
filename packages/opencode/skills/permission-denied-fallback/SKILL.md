---
name: permission-denied-fallback
description: Recover from permission denials when guidance is needed, no safe alternative exists, or multiple permissions are denied. Also use before concluding a basic tool such as shell or read is unavailable because Code Mode search did not find it, especially after an agent switch or compaction. Code Mode search is not the full tool list; check directly exposed tools first.
compatibility: opencode
---

# Permission Denied Fallback

Use this skill to distinguish tool-discovery mistakes from actual OpenCode permission denials, then recover without bypassing permissions or repeatedly asking for the same blocked capability.

## When To Use

- Use after a denied permission only when you do not understand how to continue safely.
- Use when no obvious no-permission alternative exists.
- Use when you need user guidance to continue the current task.
- Use when multiple permissions are denied in the same turn.
- Use before retrying an action that is likely to hit the same permission boundary.
- Use when Code Mode search or an `Unknown tool` error leads you to believe a basic tool is missing, including after Plan → Build switches or compaction.

## When Not To Use

- Do not use after every denied permission.
- Do not use when there is a clear safe alternative that avoids the denied permission.
- Do not use to bypass opencode permissions.
- Do not retry the same blocked action unless the user explicitly chooses a path that requires it.

## Recovery Flow

1. Classify the evidence: actual permission denial, tool-discovery failure, or unresolved availability. Apply the discovery check below before calling a tool unavailable. An empty search result or `Unknown tool` is not a permission denial.
2. Check for a safe alternative that avoids the denied permission.
3. If a safe alternative is clear, take it without asking.
4. If no safe alternative is clear, or if multiple permissions were denied in the same turn, load `common-ask-tui` and ask for guidance.
5. Integrate the user's answer and re-evaluate the implementation plan before taking another permission-sensitive action.

## Check Both Tool Surfaces

OpenCode exposes direct tools separately from the Code Mode catalog. `search(...)` inside `execute` searches only that catalog, not every tool available to the agent. In particular, basic tools such as `shell`, `read`, `grep`, and `glob` are normally direct tools and will not appear in Code Mode search. Calling `tools.shell(...)` inside `execute` can fail even when direct `shell` is available.

Before reporting that a tool is missing or asking the user to grant access:

1. Inspect the tool definitions exposed for the current turn, including direct tools outside Code Mode. Do not infer current availability from an earlier agent's restrictions, a compaction summary, or Code Mode search alone.
2. If the needed tool is directly exposed, use its advertised name and schema as a normal tool call, outside `execute`. Make only a task-authorized call consistent with current instructions; the tool's normal permission checks still apply. If a diagnostic is needed, prefer one harmless read-only call such as `pwd` in the invocation directory. Its success proves only that command is permitted, not unrestricted shell access.
3. If the tool belongs to Code Mode, discover and call its exact catalog path inside `execute` instead. Do not guess direct or nested tool names.
4. If neither surface exposes it, state that it is not exposed in the current turn; do not claim its permission is denied without a denial result. If blocked with no safe alternative, ask via `common-ask-tui`, describing the discovery failure rather than inventing a denied action.
5. If a current call returns a permission denial, follow the denial thresholds below. Correcting a mistaken Code Mode lookup is not permission bypass; routing an actually denied action through shell, Code Mode, or a subagent is.

A Plan → Build switch does not itself prove a permission grant. Conversely, a failed `tools.shell` lookup or an empty Code Mode search does not prove that Build lacks the direct shell tool. Do not change permissions, switch agents, or restart the service merely to repair a discovery mistake.

**Example:** Code Mode `search({ query: "shell" })` returns no results after switching to Build. Check the current direct tool definitions. If `shell` is present, call it directly for the authorized task instead of searching again or requesting broader access. If that direct call is denied, respect the denial.

## Denial Thresholds

- One denied permission with an obvious safe alternative: continue without asking.
- One denied permission with no clear alternative: ask via `common-ask-tui`.
- Multiple denied permissions in the same turn: ask via `common-ask-tui` before any further permission-sensitive action.
- Repeated denial for the same capability: stop retrying and ask via `common-ask-tui`.

## Required TUI Prompt

Use `common-ask-tui` with one concise question. Include a freeform fallback option every time.

Example shape:

```text
Header: Permission Guidance
Question: Permission for <specific action> was denied, and I need guidance to continue. What should I do instead?
Options:
- Try a no-permission alternative (Recommended)
- Stop this path
- Explain the blocker
- Tell the agent what to do instead
```

Keep option descriptions specific to the denied action and current task.

## Response Handling

- `Try a no-permission alternative`: choose the smallest safe path that avoids the denied permission.
- `Stop this path`: stop pursuing the blocked approach and summarize the current state.
- `Explain the blocker`: explain what was denied, why it blocked the current path, and what alternatives remain.
- `Tell the agent what to do instead`: wait for the user's guidance, integrate it, and re-evaluate the plan before proceeding.
