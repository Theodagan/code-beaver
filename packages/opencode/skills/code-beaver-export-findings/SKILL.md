---
name: code-beaver-export-findings
description: Export Code Beaver review findings to docs/reports/ as a French or English Markdown report; use after code-beaver-report or when asked to save/export findings.
compatibility: opencode
---

# Code Beaver Export Findings

## What I Do

- Save the finalized Code Beaver review report as a Markdown file under `docs/reports/`.
- Produce the exported report in French or English based on the language this skill was summoned from.
- Preserve evidence, file paths, line numbers, code snippets, and rule citations exactly.

## When To Use Me

- Use after `code-beaver-report` in the Code Beaver review pipeline.
- Use when the user asks to export, save, write, or archive Code Beaver findings.
- Do not use for unrelated reports or for source code changes.

## Inputs

- `report_markdown`: complete stored report/export document, or the explicit `code-beaver-detailed` rendering. The default chat digest is not a full export source.
- `findings`: findings array from `code-beaver-findings`, if available.
- `summary`: review summary and severity counts, if available.
- `branch`: current branch name, if known.
- `base_branch`: base branch used for the review, if known.
- `language`: optional explicit language, accepted values: `english`, `en`, `french`, `fr`, `francais`, `français`.
- `summoned_from`: optional user command or natural-language request that triggered export.

## Language Selection

1. If `language` is explicit, use it.
2. Otherwise infer language from `summoned_from` or the latest user request.
3. Use French when the invocation is primarily French or includes words such as `exporte`, `sauvegarde`, `rapport`, `constats`, `revue`, `en français`.
4. Use English when the invocation is primarily English or includes words such as `export`, `save`, `report`, `findings`, `review`, `in English`.
5. If language is unclear or mixed, load `common-ask-tui` and ask exactly one question.

### Ambiguous Language Prompt

Use `common-ask-tui` with this question when language cannot be inferred:

```text
Which language should the exported Code Beaver findings report use?
```

Header:

```text
Report Language
```

Options:

- `English (Recommended)` - Use English for headings and narrative text when the current review output is mostly English.
- `French (Recommended)` - Use French for headings and narrative text when the current review output is mostly French.
- `English` - Export the report in English.
- `French` - Export the report in French.

Only include one recommended option. Choose the recommended language from the dominant language of the current report or conversation.

## Export Workflow

Export is explicit and independent of review publication. The sidebar Report action invokes this workflow in chat. Preserve the finalized report's language. Exported documents are user-owned and are not removed by checkout retention, purge, or legacy reset.

1. If `report_markdown` was not passed explicitly, retrieve the retained reviews through `code_beaver_findings_get` and select the most recent review by `createdAt` unless a specific review was requested. Use that review's `exportDocument`/`fullReport` snapshot, not current dispositions or a digest. Former session results are read-only and can be viewed/copied for export. If only a digest is available, report the missing full evidence instead of treating it as complete.
2. Verify a complete `report_markdown`, previous Code Beaver report, or normalized findings content is available.
3. If no report or findings are available, stop and report the missing input. Do not search the filesystem, rerun Code Beaver, or fabricate findings.
4. Select the output language using the language rules above.
5. Create `docs/reports/` if it does not exist.
6. Build a report filename:

   ```text
   docs/reports/YYYY-MM-DD-code-beaver-<branch-or-scope>-<lang>.md
   ```

   Use `review` when the branch or scope is unknown. Slug values must be lowercase ASCII with non-alphanumeric characters replaced by `-`.

7. Do not overwrite an existing file unless the user explicitly requested overwrite. If the filename exists, append `-2`, `-3`, and so on.
8. Write the Markdown report to the selected path.
9. Return the saved report path and language.

## Report Content

The saved report must be complete and readable without chat context.

English structure:

```markdown
# Code Review Findings

## Metadata
- **Date**: YYYY-MM-DD
- **Source**: code-beaver pipeline
- **Branch**: <branch or unknown>
- **Base Branch**: <base branch or unknown>
- **Language**: English

## Summary
...

## Steering Compliance
...

## Changes Overview
...

## Findings
...

## Testing Advice
...

## Next Steps
...
```

French structure:

```markdown
# Constats de revue de code

## Métadonnées
- **Date**: YYYY-MM-DD
- **Source**: pipeline code-beaver
- **Branche**: <branch or unknown>
- **Branche de base**: <base branch or unknown>
- **Langue**: Français

## Résumé
...

## Conformité aux consignes
...

## Aperçu des changements
...

## Constats
...

## Conseils de test
...

## Prochaines étapes
...
```

## Translation Rules

- Translate headings, metadata labels, summaries, explanations, testing advice, and next steps.
- Preserve file paths, symbols, function names, package names, branch names, code snippets, line numbers, and quoted context exactly.
- Preserve the meaning and severity of each finding.
- In French reports, translate severity labels as:
  - `High` -> `Élevé`
  - `Medium` -> `Moyen`
  - `Low` -> `Faible`
- Do not translate machine-readable values inside code blocks.

## Guardrails

- Only write Markdown files under `docs/reports/`.
- Do not modify source files, configs, commands, skills, or files outside `docs/reports/` while running this skill.
- Do not rerun `code-beaver-context`, `code-beaver-diff`, `code-beaver-findings`, or `code-beaver-report`.
- Do not search the filesystem for stale reports when invoked by `/code-beaver-export-findings`; use only explicit input or the immediately previous assistant Code Beaver report.
- Do not invent findings, line numbers, evidence, or test results.
- If the review found no issues, export a no-findings report that states the residual risks and testing gaps from `code-beaver-report`.
- If a required write is blocked by permissions, report the intended path and ask the user to approve the write through the normal permission flow.

## Output Format

After writing, respond with:

```markdown
Exported Code Beaver findings report:

- **Path**: `docs/reports/YYYY-MM-DD-code-beaver-<scope>-<lang>.md`
- **Language**: English | French
```
