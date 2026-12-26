---
name: review
description: Run an explicitly requested code review through Code Beaver (uncommitted changes, a branch or comparison, a range, or the code as it is), publishing the findings so they outlive the chat.
---

Use this only for an explicit review request. Every completed defect review is published, so its findings are shared with OpenCode, Orca and the CLI for this checkout and branch.

**Binary.** Use `~/.code-beaver/bin/code-beaver` when it exists, else `code-beaver` on `PATH` (below: `code-beaver`). If neither exists, say Code Beaver is not installed and how to install it (`curl -fsSL https://raw.githubusercontent.com/Theodagan/code-beaver/main/install.sh | bash`, or `cargo build --release` from its repository). Do not download it unasked.

1. **Scope.** `uncommitted`, `all-vs-base`, `committed-vs-base`, `range` (with `"range"`) or `snapshot` (the code as it is, no diff). If the scope or base is unclear, ask once; never assume `main`. A review of current behaviour, or a comparison with no changes, is a `snapshot` review, not a dead end: never invent a base or a diff.
2. **Capture.** Reserve the request before any analysis:

       code-beaver call review.start '{"directory":"<checkout, absolute>","sessionId":"claude:<any stable id for this session>","actionId":"<a new unique id>","scope":"uncommitted"}'

   Optional: `"instructions"` (the user's focus), `"base"`, `"paths"`, `"name"`. It returns `request.id`, `request.status` and `prompt`. A status other than `uncertain` means an earlier review from this session is still active: say so instead of launching another.
3. **Review.** Run a subagent of type `code-beaver:reviewer` with the returned `prompt`, unchanged. It is read-only and publishes the report itself. Do not review in its place.
4. **Report the launch.** `code-beaver call review.launched '{"directory":"...","requestId":"...","agent":"Claude Code"}'`. If the subagent cannot start or fails, pass `"error":"why"` to `review.launched`, then `code-beaver call review.ended '{"directory":"...","requestId":"...","reason":"failed to start"}'`.
5. **Answer.** Give the reviewer's verdict and the published finding IDs (`code-beaver findings`). If publication failed, report the blocker; do not present unpublished review findings as completed.

A clean review does not close older findings. Reviewing never fixes: fix only what the user asks for.
