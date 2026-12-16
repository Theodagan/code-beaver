---
name: code-beaver-detailed
description: Produce the opt-in full Code Beaver review report for users who explicitly request detailed chat output.
compatibility: opencode
---

## What I do

- Transform findings from `code-beaver-findings` into the complete legacy Markdown review report.
- Preserve its full summary, steering compliance, changes overview, finding details, testing advice, and next steps.

## When to use me

- Use only when the user explicitly asks for the detailed/full report in chat or explicitly invokes `code-beaver-detailed`.
- This is an optional presentation of a review that is also recorded by Code Beaver; it does not change the default digest behavior.

## Workflow

1. Input: receive the completed structured review from `code-beaver-findings`.
2. Include:
   - **Summary** (3–5 sentences explaining branch purpose and scope)
   - **Steering Compliance** (whether steering docs were detected, files loaded, Pass | Fail | Warn)
   - **Changes Overview** (changed files and purpose)
   - **Findings** grouped by severity, then file
   - **Testing Advice** grounded in performed checks and known gaps
   - **Next Steps** when useful
3. Format each finding with the exact fields `Context`, `Problem`, `Violation`, and `Fix Suggestion`.
4. Keep stable `code-beaver-finding` anchor blocks returned by `code_beaver_review_publish` intact.

## Nomenclature contract

- Findings use severity labels `High`, `Medium`, `Low` and exact fields `Context`, `Problem`, `Violation`, and `Fix Suggestion`.
- Do not invent aliases such as `H1` identifiers, `Observed`, `Required remedy`, or `Recommended fix`.

## Guardrails

- This skill does not override the default compact review digest. Request routing belongs to Sherlock's definition.
- Publish actual Code Beaver findings with the complete structured evidence required by `code_beaver_review_publish`; use the returned compact presentation by default. The user’s explicit request for this detailed chat rendering permits the full report to be shown.
- Every review requires a request ID and exact captured-source fingerprint. Never invent provenance.
- Keep anchors and stable finding IDs when rendering findings in chat. A clean review does not close old findings.
- Never fabricate tests, compliance, captured evidence, patches, or publication success.
- Completed Code Beaver reviews publish through `code_beaver_review_publish` before findings appear in chat, including detailed output and a single-finding review. Keep returned links verbatim and preserve evidence, severity and verification limits.
- If publication fails, report the blocker and verification limits, not unlinked review findings. Capture and re-analyze if initial capture was missed; never retrofit provenance. Revalidate after branch/reset drift. No invented IDs/links or unpublished backlog.
- Export remains separate and runs only when explicitly requested.

## Output format

```markdown
# Code Review

## Summary
> [3–5 sentences]

## Steering Compliance
- **Steering Docs**: [Yes/No]
- **Files Loaded**: [list]
- **Status**: [Pass/Fail/Warn]

## Changes Overview
| File | Purpose |
|------|---------|
| ... | ... |

## Findings
### High - [File]: [Issue]
### Medium - [File]: [Issue]
### Low - [File]: [Issue]

## Testing Advice
- [Actual verification and gaps]

## Next Steps
1. [Action, if useful]
```
