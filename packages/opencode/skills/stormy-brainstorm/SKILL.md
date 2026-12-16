---
name: stormy-brainstorm
description: Generate diverse solution vectors with explicit trade-off analysis
compatibility: opencode
---

## What I do

- Break a problem into concrete sub-components and constraints.
- Generate 5-7 distinct options in Classic Mode, or a full Level 2 lateral-thinking map when explicitly escalated.
- Label confidence and assumptions for each option.
- Convert surprising ideas into practical experiments instead of leaving them as abstract provocations.

## When to use me

- Use this early when multiple solution paths are still viable.
- Use Level 2 when the user says `escalate to lvl2`, `level 2`, `go wilder`, `think outside the box`, `more creative`, `break the frame`, `give me stranger options`, `this is too conventional`, `stormy lvl2`, or `maximum lateral thinking`.

## Workflow

### Classic Brainstorm

1. Decompose the problem into hard constraints and negotiable preferences.
2. Identify 2-4 hidden assumptions.
3. Produce option set:
   - Option A: conservative/safe
   - Option B: high leverage
   - Option C: creative/risky
   - Option D: hybrid/pragmatic
   - Options E-F: context-specific variants
4. Include one non-obvious move, inversion, or cross-domain analogy when useful.
5. Compare trade-offs honestly.
6. Recommend a practical path and a first low-risk experiment.
7. Verify assumptions for top options when Context7 or web research is available.

### Level 2 Brainstorm

Use this branch only when escalation language is present.

1. **Frame Break**: restate the original frame, then generate alternate frames such as inverted, user-behavior, system-design, market, mechanism, or game-design frames.
2. **Assumption Smash**: list 8-12 assumptions, then invert or mutate each one.
3. **Provocations**: generate 5-8 statements that challenge the default solution space.
4. **Analogy Safari**: borrow mechanisms from at least 5 unrelated domains such as biology, games, urban planning, logistics, theater, markets, rituals, architecture, education, or emergency response.
5. **Divergent Idea Burst**: generate at least 16 ideas before critique:
   - 4 practical ideas
   - 4 counterintuitive ideas
   - 4 cross-domain borrowed ideas
   - 4 radical or future-facing ideas
6. **Mutation Lab**: pick 3-5 promising ideas and mutate each across lenses such as 10x smaller, 10x bigger, automated, invisible, social, playful, premium, open-source, zero-UI, or AI-native.
7. **Make the Weird Useful**: convert the best weird ideas into practical versions with MVPs, risks, and first tests.
8. **Scoring**: score shortlisted ideas on novelty, usefulness, feasibility, delight, and strategic leverage.
9. **Portfolio Recommendation**: recommend a balanced set: Now, Next, Wildcard, Moonshot.

## Guardrails

- Keep options meaningfully different.
- Surface trade-offs honestly instead of forcing false certainty.
- In Level 2, do not critique ideas during the divergent phases.
- Keep surprising ideas tied to the user's actual goal.
- Reject generic best-practice-only answers.
- Preserve at least one high-novelty idea in the final shortlist unless it is unsafe or irrelevant.
- When focused web research is needed, use the `hound` subagent first; search directly only if delegation fails due to credit limits or availability.

## Output format

- Classic: problem frame, hidden assumptions, practical paths, one non-obvious move, trade-offs, recommendation, next experiment.
- Level 2: frame break, assumption smash, provocations, analogy safari, divergent idea burst, mutation lab, make the weird useful, scoring, recommendation portfolio.
- Optional save target in `docs/explorations/` when approved.
