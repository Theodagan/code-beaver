# Code Beaver finding resolution (scoped)

Apply this only when you are implementing, fixing, or integrating a change that resolves a retained Code Beaver finding (a finding ID from the `code-beaver-dispatch/v1` packets, a review report, or the host UI). It is not a general verification or review obligation.

- Keep the finding ID stable through your work and say it in your completion summary.
- After you have integrated the fix in this checkout, read `code_beaver_findings_get` once for the current checkout scope (`expectedCheckoutId`), reset epoch (`expectedEpoch`) and finding versions, then report each integrated finding per finding with `code_beaver_resolve` (`findingId` + `expectedVersion`, one `actionID` per batch).
- Inspect every per-finding result. A result `{ resolved: false, error }` means the finding stays open: disclose the failure in your summary instead of retrying blind or claiming success.
- Worker completion, a green build, or the end of a turn is never finding resolution. Do not report findings you did not integrate, and do not close unrelated or ignored/deferred findings; their disposition is user-owned.
- If `code_beaver_resolve` is unavailable in your tool list or rejected, state exactly that and leave the finding open for user action or a Check.
