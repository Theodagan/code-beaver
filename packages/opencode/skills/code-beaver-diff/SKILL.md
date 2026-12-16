---
name: code-beaver-diff
description: Gather branch changes and diff information for review
compatibility: opencode
---

## What I do

- Identify the current branch and its base.
- Collect the full diff of changes.
- Prioritize changed files for review scope.

## When to use me

- Use this before reviewing a branch so the full review scope is understood, not just the latest file touched.
- Branch-diff scope only: load this skill only for branch or comparison reviews. A no-diff review of the current code (`scope: "snapshot"`) has no baseline: capture it with `code_beaver_review_capture` (no paths), skip diff gathering, and never manufacture a diff or pick a historical base. If a comparison turns out empty, run the no-diff review instead of stopping.

## Workflow

1. Use git commands to inspect status, tracked branch state, recent commit history, and the diff from the base branch.
2. Detect the best base branch from local or remote `main` or `master` variants.
3. Read both summary diff stats and the full patch for all commits included in the review scope.
4. Prioritize files with runtime logic, data handling, auth, migrations, or state transitions.
5. Deprioritize generated files, assets, and lockfiles unless they imply meaningful risk.

## Guardrails

- Review all branch changes, not only staged edits or the latest commit.
- Record renames, deletions, and large file churn because they change review risk.
- Call out when the branch is dirty or when untracked files may affect the result.

## Output format

Return a structured diff summary with:
- `branch`: current branch name
- `base_branch`: detected base branch
- `total_changed_files`: count
- `files`: array of objects with path, additions, deletions, priority
- `logic_files`: count of code files (for review scope)
- `config_files`: count of config changes
