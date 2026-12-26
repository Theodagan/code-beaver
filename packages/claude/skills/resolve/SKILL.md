---
name: resolve
description: Report Code Beaver findings as resolved after you integrated their fixes. Use when implementing, fixing or integrating a change that resolves a finding ID (a dispatched finding, a review report).
---

This applies only when you are implementing, fixing or integrating a change that resolves a retained Code Beaver finding. It is not a general verification or review obligation.

**Binary.** `~/.code-beaver/bin/code-beaver` when it exists, else `code-beaver` on `PATH`. If neither exists, state that and leave the finding open.

1. Keep the finding ID stable through your work and say it in your completion summary.
2. After you have integrated the fix in this checkout, report each integrated finding:

       CODE_BEAVER_ACTOR=claude code-beaver resolve CB-0003 --note "what you changed and how you verified it"

   The command reads the current checkout scope, reset epoch and finding versions once, then reports each ID.
3. Inspect every per-finding result. `CB-0003: <error>` means the finding stays open: disclose the failure instead of retrying blind or claiming success.

Worker completion, a green build or the end of a turn is never finding resolution. Do not report findings you did not integrate, and do not close unrelated, ignored or deferred findings: their disposition is the user's. If you cannot run the command, state exactly that and leave the finding open for the user or a Check.
