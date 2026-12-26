---
name: code-beaver-findings
description: List, show and check the retained Code Beaver findings of this checkout (IDs like CB-0003). Use when the user asks what findings are open, asks about one, or asks whether it is still present.
---

# Code Beaver findings

Use the `code-beaver` MCP server's tools, not the `code-beaver` shell command: the Codex sandbox
blocks it. Every tool takes `directory`, the absolute path of the checkout. Findings belong to that
checkout and its current branch.

- `findings_list`: open findings (`includeClosed` for the rest), plus pending review requests.
- `finding_get`: one finding with its evidence, proposed fix, the user's steering and history.
- `assess`: whenever the user asks whether a finding is still present (or to check it), read the current
  code, then **always record the answer with this tool before replying**: `present`, `absent` or
  `unknown`, with a `note` naming the evidence. Recording changes no code, so do it even when told not
  to modify anything. An assessment is not a resolution: it leaves the finding's state alone, and the
  user decides what to do. Do not edit code while checking.

Show findings High first, with ID, title and `file:line`. Keep IDs exactly as returned.

Ignoring, deferring, reopening and steering are the user's decisions; no tool here does them. Point the
user to the Code Beaver panel in Orca or OpenCode.
