---
name: code-beaver-review
description: Run an explicitly requested implementation or change review through immutable capture, complete Code Beaver publication and a linked digest, preserving any accompanying audit as a separate deliverable.
compatibility: opencode
---

## What I do

- Orchestrate the complete code review pipeline.
- Execute context discovery, diff gathering, findings analysis, report generation, and optional report export.
- Provide a single entry point for full review workflow.

## When to use me

- Use for explicit code reviews of implementations, uncommitted changes, branches, PRs, commits, or comparisons.

- Use this for an end-to-end review of the current branch or a requested comparison against a base branch (run the diff phase).
- This skill implements the review pipeline only. Sherlock's definition owns request routing.

## Workflow

### Starting a review on your own

1. Establish the requested implementation/change scope. If scope or base is unclear, ask once with `common-ask-tui`; never assume `main` or change categories because capture is missing.
2. Before analysis, call `code_beaver_review_capture` without `requestID`. It reserves the review request for this session and returns `requestID` and `sourceFingerprint`.
3. Run the phases below. Publish complete structured findings and use the returned digest in chat; full evidence belongs in the workspace.
4. Findings are shared by sessions on the same checkout and branch; requests and chat delivery remain session-owned. Chat findings are title-first: severity/title, secondary ID/absolute-file metadata, then explicit Details/Context/Discuss/Explain actions. Preserve the publication's renderer tokens verbatim.

### Reviewing code as it is (no diff)

A review of the code as it currently exists (a version in production, a branch equal to its base, a directory with no Git history, “review this module”, “investigate X”) is a normal review, not an audit and not a dead end. There is exactly one such mode: the current code.

1. Call `code_beaver_review_capture` with `scope: "snapshot"`. No paths, no base, no diff: it only records the identity of the current code and returns `requestID` and `sourceFingerprint`. Keep any focus (for example “zoom date mismatch”) as the review's guiding question.
2. Skip the diff phase. Choose and inspect the files the focus requires yourself, and cite file paths and line numbers from what you actually read.
3. Run the findings and report phases, then publish through `code_beaver_review_publish` with that `requestID` and `sourceFingerprint`. Findings may refer to any existing file in the checkout (plain relative paths). The review is stored as a no-diff review.
4. State in the digest that this is a no-diff review of the current code, with the files inspected.
5. Never fall back to `kind: "audit"`, never invent a base or a diff, and never pick an arbitrary historical commit to obtain a diff.

### Reviews accompanied by an audit

Sherlock owns routing; this workflow preserves every requested deliverable. For “review the implementation and audit the UX” or similar mixed requests:

1. Keep the implementation review and audit additive. “Whole plugin” is coverage, not an audit-only replacement for an explicit review. Clarify the review's baseline/capture selection without dropping the audit; only an explicit user decision may remove the review requirement.
2. Declare two evidence scopes: the captured comparison (or no-diff snapshot) for the review, and the current-system coverage and criteria for the audit. Capture and analyze the review before drawing review conclusions. Never manufacture a baseline or synthetic diff to fit the audit into this pipeline.
3. Complete all review phases and publish only findings supported by the captured review evidence. Keep audit-only observations in a separate set; unchanged code outside the captured file selection cannot be published through the current review contract.
4. Produce one response with **Implementation review** (the returned digest verbatim), **Audit** (cited observations, criteria and evidence limits), and shared priorities/verification limits. State that the audit is chat-only and is not retained in the Code Beaver report or finding pool. Source inspection, headless rendered tests and live observations are different evidence levels.
5. Avoid duplicate defects: reference a successfully published finding's returned ID from the audit section when both passes support it; keep audit-only extensions distinct. Do not invent audit tags, IDs or action links, or alter the publication schema.
6. If the review has no changes or capture/publication is blocked, explicitly report that limitation. Independently supported audit work may still be delivered, but it does not complete the requested review; do not relabel unpublished review findings as audit findings to bypass publication.

### Captured OpenCode workspace requests

Every completed defect review publishes so findings appear in the active checkout-and-branch workspace, whether started by the plugin or requested in chat.

- **A request that supplies `requestID`** (started from the plugin): call `code_beaver_review_source` before analysis and keep its `sourceFingerprint`. This immutable patch is the authoritative comparison: do not rerun live diff gathering, replace its base, or widen its file selection.
- **A branch or comparison review asked for in chat (no `requestID`)**: clarify the scope, then call `code_beaver_review_capture` without `requestID` before analysis. It reserves a request and returns its `requestID` and `sourceFingerprint`. The repository default base is resolved locally or configured in the Code Beaver sidebar; never invent `main`.
- **Uncommitted implementation reviews:** capture scoped changes before analysis just as for branch/comparison reviews. Missing capture blocks publication; never invent provenance.

Publish reviews through `code_beaver_review_publish` with the request ID, exact fingerprint and complete structured evidence, including a review with one finding. Use the returned compact digest and stable anchors verbatim; do not echo the full report by default. Executable suggestions use the optional zero-based `patches` map; narrative advice stays `fix_suggestion`. Never fabricate patches. Publication does not trigger viewers, models or fixes.

Completed Code Beaver reviews publish before findings appear in chat. If publication fails, report the blocker and verification limits, not completed unlinked review findings. If initial capture was missed, establish scope, capture, and analyze the frozen source afresh; never retrofit provenance onto an earlier conclusion. Revalidate after branch/reset drift. Never invent IDs/links or queue an unpublished backlog.

1. **Context Phase**:
   Load `code-beaver-context`.
   
   - Discover and load steering documents
   - Extract constraints for enforcement
   - Output: context summary
     - Structured publications enter the checkout-and-branch store with source-session provenance. Passive reads never launch viewers or models.

2. **Captured Source Phase (all reviews)**:
   Load `code-beaver-diff`.
   
   - Load this phase for implementation, uncommitted, branch and comparison reviews.
    - Receive an explicit base or resolve local repository default-branch information; ask when unresolved, never assume main
   - Gather all changes
   - Build file inventory with priorities
   - Output: diff summary
   - A supplied request uses its immutable source; never substitute a live diff or manufacture one.

3. **Findings Phase**:
   Load `code-beaver-findings`.
   
   - Use context from phase 1
   - Use diff from phase 2
   - Analyze each file for issues
   - Output: findings array with severity

4. **Report Phase**:
   Load `code-beaver-report`.
   
   - Transform findings into markdown
   - Include compliance status
   - Provide testing advice
    - Output: complete structured publication plus compact chat digest

5. **Optional Export Phase**:
   Load `code-beaver-export-findings` only when export is explicitly requested.

   - Run this phase only if the user asked to export, save, write, or archive the report before the review, or asks to do so after seeing the chat report
    - Use the stored full report/export document, not the compact chat digest
   - Select French or English from the invocation language
   - If language is unclear, use `common-ask-tui` to clarify
   - Save exported reports under `docs/reports/`
   - Output: saved report path and language

## Input

- `base_branch` (optional string) - explicit comparison base; otherwise resolve local repository information or ask

## Execution Order

Strict sequence - do not skip phases. Each phase depends on the previous:
1. Context must be loaded before findings can enforce rules
2. Capture source before changed files are analyzed; never skip capture or phase 2
3. Findings must be complete before report can be generated
4. Report must be complete before optional export can run

## Guardrails

- Do not skip a phase because a later phase depends on its outputs.
- If a branch or comparison review has an empty diff or no detectable base, do not stop: run a no-diff review of the current code (see “Reviewing code as it is”). Report there is nothing to review only if the user declines it.
- If required inputs are missing, report the gap instead of fabricating data.
- Do not write a report file unless the user explicitly requested export.
- Only save exported reports under `docs/reports/`.

## Output format

Review digest from `code-beaver-report`. For a combined request, preserve that digest verbatim and append the separately labeled audit and shared priorities/verification limits as described above. Load `code-beaver-detailed` only for an explicit complete-report request. If export was requested, append the saved path and language from `code-beaver-export-findings`; disclose that the current stored review export does not include the chat-only audit.
