---
name: code-beaver-findings
description: Analyze code for bugs, security issues, logic errors, and standards violations
compatibility: opencode
---

## What I do

- Review each changed file against loaded constraints.
- Identify bugs, security vulnerabilities, logic errors, and standards violations.
- Assign severity levels (High/Medium/Low) to each finding.
- Cite specific line numbers and violated rules.

## When to use me

- Use this after loading review context and branch diff details.
- Focus on issues that are actionable, credible, and tied to the actual patch.

## Workflow

### Captured review evidence and publication

Before review analysis, establish scope and capture source or read the supplied request's immutable source. Retain its request ID and exact fingerprint. Missing capture blocks this pipeline; it does not authorize another publication route. Sherlock's definition owns request routing.

For contract bugs, inspect the producer, consumer and schema/transport boundary. Use a targeted executable test or reproduction when available; distinguish evidenced defects from tentative hypotheses and unverified runtime effects. Store verification limits in the evidence.

For an accompanying audit, keep captured-review findings and audit-only observations separate. A concern such as UX or security does not determine its evidence origin: publish it as a review finding only when the captured evidence supports it. Keep observations outside that scope in the separately labeled chat-only audit; never invent a diff, audit field or finding ID to publish them. If both passes support the same defect, publish it once and reference its returned ID from the audit, with audit-only extensions clearly distinguished. Do not move unpublished review findings into the audit to bypass a publication failure.

Completed Code Beaver reviews publish through `code_beaver_review_publish` before findings appear in chat, including a review with one finding. Successful publication returns authoritative IDs and linked Markdown; use it verbatim, preserving evidence, severity and verification limits.

If publication fails, report the blocker and verification limits, not completed unlinked review findings. If initial capture was missed, capture and analyze source afresh; never retrofit provenance. Revalidate after scope/reset drift. No invented IDs/links or unpublished backlog.

1. Read context from `code-beaver-context` skill output.

2. For each high/medium priority file from `code-beaver-diff`:

   a. **Bug Detection**:
      - Null/undefined handling
      - Error handling gaps
      - Race conditions
      - Memory leaks
      - Off-by-one errors

   b. **Security Review**:
      - Input validation
      - Authentication/authorization gaps
      - SQL injection vectors
      - XSS vectors
      - Hardcoded secrets
      - Insecure dependencies

   c. **Logic Analysis**:
      - Incorrect business logic
      - Missing edge case handling
      - State management issues
      - API contract violations

   d. **Standards Enforcement** (from context):
      - Tech stack violations (banned libraries)
      - Coding standard violations
      - Architecture pattern violations

3. For each finding, capture:
    - File path
    - Line number(s)
    - Severity (High/Medium/Low)
   - The code snippet causing the issue
   - Which rule/standard is violated (cite context file if available)

4. Categorize findings by severity.

## Guardrails

- Do not invent speculative issues without code evidence.
- Prefer a smaller set of high-confidence findings over exhaustive nitpicks.
- Only mark an item blocking when it creates clear correctness, safety, or compliance risk.
- Mention positive review outcome when no meaningful issues are found.

## Output format

Return an array of findings with:
```
- file: path/to/file
  line: <number> or "<range>"
  severity: High | Medium | Low
  type: bug | security | logic | standards
  context: "<quoted code>"
  problem: "<explanation>"
  violation: "<rule violated, cite source>"
  fix_suggestion: "<how to fix>"
```

Also return:
- `summary`: counts by severity and type
- `blocking_issues`: High severity items that should block merge

`code_beaver_findings_get` provides retained branch finding IDs, states and scope guards. Keep IDs as metadata. A confirmed recurrence may reopen its existing ID through structured review publication. Ignored findings remain ignored; only the user may ignore or explicitly reopen them. A clean review does not close old findings. Use `code-beaver-report` for the default linked digest.

Analyze the exact captured source with quoted evidence and line citations; never manufacture a diff. For a `snapshot` (no-diff) source nothing is captured but the code state: cite the files you inspected with line numbers, and do not describe findings as “introduced” or “changed” since no change is being reviewed. Field and severity aliases are forbidden in structured finding payloads.
