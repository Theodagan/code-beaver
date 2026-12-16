---
name: code-beaver-report
description: Publish complete captured-review evidence and present Code Beaver's linked digest; for review-plus-audit requests, retain the digest verbatim within one response with a separately labeled chat-only audit.
compatibility: opencode
---

## What I do

- Produce a compact, evidence-grounded review digest; the plugin workspace retains full finding details.
- Preserve exact captured provenance, stable finding IDs and verification limits.

## When to use me

- Use after a captured Code Beaver review. Sherlock's definition owns request routing.

## Workflow

1. Require the review's request ID and exact captured-source fingerprint before publication.

2. For a review, provide:

   - A short summary that identifies scope and principal concern.
   - Every finding in three logical regions: severity + bold title; secondary stable ID and real absolute file location; Details / Set as context / Discuss / Explain actions. Use the publication's returned presentation verbatim; never fabricate action links.
   - Justified shared-root-cause summaries, each separate and linked to its findings; leave unrelated findings ungrouped.
   - Important verification limits and links/actions available in the plugin.
   - Do not automatically include full code excerpts, violation prose, fix blocks, or the full changes table.
3. Completed Code Beaver reviews publish through `code_beaver_review_publish` before findings appear in chat, including a review with one finding. If publication fails, report the blocker and verification limits, not completed unlinked review findings.
5. Show Risks only when they are concrete consequences of leaving a finding unfixed; omit filler. Do not confuse these with implementation risks.

## Combined review and audit response

- Present one assessment with **Implementation review**, **Audit**, and shared priorities/verification limits. Preserve the publication's returned digest verbatim in the review section; the additional audit does not require opting into a full legacy review report.
- Keep the audit's declared scope, criteria, cited observations and verification limits separate from the captured comparison. State that the audit is chat-only and is not retained in the Code Beaver report or finding pool. Do not imply that stored reports or exports include it.
- Publish only captured-review findings through the current schema. Do not add unsupported audit fields, fabricate IDs/action links or rewrite anchors. When both passes support one defect, reference its published ID in the audit rather than creating a second finding; identify audit-only extensions separately.
- If review publication fails, show the review blocker, not unlinked review findings. An independently supported audit may still follow, but cannot be used to relabel unpublished review findings or claim the combined request is complete.

## Nomenclature contract

- Structured publications still follow the `code_beaver_review_publish` schema exactly. Chat digest formatting does not rename structured fields.
- Keep stable finding IDs and their anchors for navigable findings. Never fabricate IDs or severity.

## Guardrails

- Every completed review must be published with complete structured evidence; default chat output is not the full publication.
- Reviews pass the request ID and exact source fingerprint. Never invent provenance or replace the supplied immutable source with a live diff.
- If capture was missed, capture and re-analyze afresh rather than relabeling old analysis. Revalidate after scope/reset drift.
- Use returned linked Markdown verbatim. Stored and chat evidence, severity and verification limits must agree. No invented IDs/links or silently queued unpublished backlog.
- Keep IDs/anchor blocks in the selected digest. Clean reviews never silently resolve earlier findings.
- Explicit `code-beaver-detailed` invocation is the path for the full legacy report. Explicit exports use `code-beaver-export-findings`.

## Output format

Review digest example (adapt detail to the findings):

```markdown
# Code review · [scope]

[Short summary and relevant limits.]

[Optional shared cause summary with its linked finding IDs.]
[Severity] **[Finding title]**
[Secondary ID and real absolute file location]
[Details] [Set as context] [Discuss] [Explain]

[Open workspace] [Discuss]
```
