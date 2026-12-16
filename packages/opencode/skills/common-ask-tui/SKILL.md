---
name: common-ask-tui
description: Ask questions via TUI with dynamic options and a default agent choice
compatibility: opencode
---

## What I do

- Turn clarifications, guided reflection frontiers, and workflow decision points into one well-formed `question` tool call.
- Present one or more simultaneously answerable questions with a recommended default first for each.

## When to use me

- Use this when a task cannot safely continue without one or more user decisions.
- Use this when a workflow explicitly requires user guidance during reflection, synthesis, or decision selection.
- Finish all non-blocked work first, then ask the smallest coherent decision packet.

## Workflow

1. Identify the missing or guidance-worthy decisions and their prerequisite relationships.
2. Inspect the workspace for relevant facts (files, paths, existing config, prior decisions) before drafting questions.
3. Select only decisions that are simultaneously answerable from the current context. Defer any question whose options depend on another unanswered question.
4. In each question, or in the user-visible message immediately before the tool call, state the concise known facts, inspected paths/references, unresolved decision, and basis for the recommendation.
5. Make one `question` tool call whose `questions` array contains the ready decision packet. Use one question when that is all that is ready.
6. Give each question 2-5 concrete options. Put the recommended option first and label it `(Recommended)`.
7. Keep labels brief, keep descriptions specific, avoid catch-all options, and state what each answer changes.

## Guardrails

- Do not ask permission questions when a reasonable default exists, except when a permission recovery skill explicitly requires TUI guidance.
- Do not batch unrelated decisions merely to reduce round trips.
- Do not batch a question whose options depend on another answer in the same packet.
- Use custom user input only when fixed options are too restrictive.
- Do not ask the user for facts that can be safely discovered from the workspace; inspect first and surface what was found instead.

## Output

- One `question` tool invocation containing the smallest coherent packet, with concise headers, focused options, and a clear default for each question.
