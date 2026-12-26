---
name: code-beaver-review
description: Run an explicitly requested code review (uncommitted changes, branch, commit range, or the code as it is) through Code Beaver, so it is captured, published and its findings retained. Use when the user asks to review code.
---

# Code Beaver review

One review is: capture, analyze the captured source, publish. You are the reviewer. A review is
read-only: do not modify source files, run formatters, commit or export anything.

Use the `code-beaver` MCP server's tools. Do not use the `code-beaver` shell command: the Codex
sandbox blocks it. Every tool takes `directory`, the absolute path of the checkout.

## Steps

1. **Scope.** Establish what to review. If the scope or base is unclear, ask once; never assume `main`.
   - `uncommitted`: working-tree changes;
   - `committed-vs-base` or `all-vs-base`: a branch (without or with uncommitted changes), with `base`;
   - `range`: a commit or `A..B`, in `range`;
   - `snapshot`: the code as it is now (a module, a release, "investigate X").
2. **Capture** with `review_start`, passing the user's focus as `instructions`. Keep `requestId` and
   `fingerprint`. If it returns `existing`, an earlier request of this conversation is still pending:
   tell the user, and only finish it or cancel it (`review_cancel`, with their approval).
3. **Brief.** Call `review_brief` and follow it: review method, severity and report format.
4. **Source.** Call `review_source`, following `nextOffset` until it is null. Analyze only that patch;
   never substitute a fresh `git diff`, another base or a wider file selection. Read surrounding code
   and project steering (`AGENTS.md`, `docs/steering/`, ...) as context.
5. **Publish** with `review_publish`, including a review with one finding or none. If it is refused,
   read the error, fix the report and publish again.
6. **Reply** with a short verdict, each finding's severity, title, ID and `file:line`, and the limits of
   what you verified. Mention that fixes are a separate step.

## Rules

- Prefer a few high-confidence findings to nitpicks. Never invent an issue without code evidence.
- Findings appear in chat only after publication succeeded. If capture or publication fails, report the
  blocker; do not present unpublished findings as a completed review, and never invent IDs.
- **No diff is not a dead end.** If a comparison is empty or has no detectable base, run a `snapshot`
  review: choose the files the focus requires, cite the lines you read, and do not call anything
  "introduced" or "changed". Never pick an old commit just to obtain a diff. Say it is a no-diff review.
- A request for a review *and* an audit keeps both: publish only findings supported by the captured
  source; give audit-only observations separately and say they are chat-only, not retained.
- A clean review does not close older findings. Ignored findings stay ignored.
- If the request was captured but scope or branch changed before you finished, capture and analyze
  again; never attach old conclusions to a new capture.
