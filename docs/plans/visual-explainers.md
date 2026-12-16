# Visual explainers for findings

Status: first cut implemented 2026-12-06 (option A below, with three output formats). Replaces
the Plannotator-based Explain: Code Beaver no longer depends on Plannotator anywhere.

## Goal

A finding names a line and describes a problem. That is often not enough to understand it:
how execution gets there, what data arrives, which branch fails, what breaks afterwards, and
what the fix changes. An explainer shows all of that, with the real code at each step.

## What an explainer contains

| Part | Shows | Source |
|---|---|---|
| Summary | The problem in plain words | agent |
| Call path ("frames") | 1-12 steps from the entry point to the failing line, each with the **real code around it** (cited lines marked) and a note | agent cites file:line; **daemon reads the code** |
| Flowchart | Branches and the data path, with failure and fix nodes coloured | agent |
| Sequence | Who sends what to whom (components, services) | agent |
| Fix | The fix in words, a code sketch, and the review's exact patch when there is one | agent + review |
| Reproduce | Steps to see it happen | agent |

The agent never supplies code it claims is in the repository: the daemon reads every frame
from the checkout and refuses a frame past the end of its file. Diagrams come from the agent's
structured spec, rendered deterministically (no model, no network, no scripts in the page).

## Options considered

| | Option | For | Against | Status |
|---|---|---|---|---|
| A | **Structured spec → daemon renders** (HTML page, Excalidraw board, Markdown + Mermaid) | Real code guaranteed; same look every time; works offline; three outputs from one spec; small agent output | The agent cannot invent a layout | **Built** |
| B | Agent writes free-form HTML | Unlimited visuals | Code can be invented; inconsistent; scripts in pages; large output | Rejected |
| C | Excalidraw only | Editable, opens in Orca's Excalidraw plugin | Poor for code listings; not shareable as text | Kept as one output of A |
| D | Mermaid only (Markdown) | Renders on GitHub, in docs, in PRs | No code highlighting of the failing line; layout control is limited | Kept as one output of A |
| E | Plannotator annotation (previous) | Interactive annotation | External dependency; viewer launch flow; not a diagram | Removed |
| F | Live call-stack capture (run the code, record the stack) | Ground truth | Needs a reproduction and language-specific tracing; slow; unsafe to run unattended | Possible later, behind a "Reproduce and trace" action |
| G | Static call graph from a language server / tree-sitter | Exact callers without the model | Per-language tooling in a lean daemon | Possible later as a *hint* the agent receives |

## Where it shows

- **Orca**: the finding's **Explain** tab (call path with code blocks, flowchart as a tree that
  follows the arrows, sequence, fix, reproduction) plus buttons to open the Excalidraw board,
  the page and the Markdown in Orca's editor.
- **opencode**: Explain asks the conversation's agent to write it (`code_beaver_explain_publish`
  tool); the files open from the checkout.
- **Files**: `.code-beaver/explainers/<ID>.html|.excalidraw|.md` (never part of a review capture).
  Settings → Explainers chooses the formats (default: page and board).

## Next ideas (not built)

1. "Explain again" keeps the previous version and shows what changed in the code since.
2. Static call-graph hints (G) passed to the agent, to cut its search time.
3. A clickable page: each frame links to the file at that line (`file://` / editor URI).
4. Explain a whole review: one board linking every finding's path.
5. "Reproduce and trace" (F) for findings with a reproduction.
