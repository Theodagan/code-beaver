---
name: code-beaver-context
description: Discover and load project steering documents and constraints
compatibility: opencode
---

## What I do

- Locate and read steering documents in the project.
- Extract operational constraints, allowed tech stacks, and coding standards.
- Return a structured context object for the review pipeline.

## When to use me

- Use this at the start of a review so findings are checked against project-specific rules.

## Workflow

### Publication preflight

Before review analysis, establish scope and capture source or read the supplied request's immutable source. Retain its request ID and exact fingerprint. `code_beaver_findings_get` may inspect the common pool but never replaces capture. Request routing belongs to Sherlock's definition.

If initial scope was missed or branch/reset drift is detected, establish current scope and re-inspect relevant evidence before fresh publication; never merely refresh guard values and replay an old conclusion.

Completed Code Beaver reviews require successful `code_beaver_review_publish` before findings appear in chat. If publication fails, report the blocker and verification limits, not completed unlinked review findings.

1. Use `glob` and `read` to load steering files under `docs/steering/` and any feature specs that affect the changed area.
2. Extract concrete review rules: stack constraints, architectural boundaries, testing expectations, security requirements, and naming conventions.
3. Separate hard rules from advisory guidance.
4. If feature-level requirements or design docs exist, capture the obligations they introduce.
5. If no steering exists, state that clearly and fall back to general safety, maintainability, and security standards.

## Guardrails

- Prefer repo files over assumptions.
- Cite the file path for each important rule.
- Keep the context focused on constraints that affect review decisions.

## Output format

Return a structured context summary with:
- `steering_found`: boolean
- `steering_files`: array of loaded file paths
- `constraints`: array of specific rules to enforce
- `fallback_standards`: any default standards being applied
