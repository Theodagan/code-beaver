---
name: code-beaver-resolve
description: Apply this when implementing, fixing or integrating a change that resolves a retained Code Beaver finding (an ID like CB-0003), and to report it resolved. Not a general verification or review step.
---

# Code Beaver finding resolution

Use the `code-beaver` MCP server's tools, not the `code-beaver` shell command: the Codex sandbox
blocks it. Every tool takes `directory`, the absolute path of the checkout.

1. Before fixing, read the finding with `finding_get`. If it has user steering and its fix choice is
   `steering`, follow the steering rather than the proposed fix.
2. Keep the finding ID stable through your work and say it in your completion summary.
3. After the fix is integrated **in this checkout**, call `findings_list` once for the current
   `checkoutId`, `epoch` and finding versions.
4. Report each integrated finding with `resolve`: `expectedCheckoutId`, `expectedEpoch`, and
   `findingId` with `expectedVersion`, plus a `note` saying what fixed it.
5. Inspect every result. A finding that was not resolved stays open: say so in your summary instead of
   retrying blind or claiming success. If it changed, read it again before deciding.

## Rules

- A finished worker, a green build or the end of a turn is never a resolution.
- Do not report findings you did not integrate (a fix on another branch or worktree is not integrated).
- Do not close unrelated, ignored or deferred findings: their disposition is the user's.
- If `resolve` is unavailable or refused, say exactly that and leave the finding open for the user or a
  later check.
