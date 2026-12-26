# Daemon protocol (v1)

Newline-delimited JSON-RPC over a Unix socket (`code-beaver status` prints its path).
Only processes of the same user may connect.

```
→ {"id": 1, "method": "state.get", "params": {"directory": "/path/to/checkout"}}
← {"id": 1, "result": { ... }}
← {"id": 1, "error": {"message": "Finding changed; refresh before resolving"}}
```

After `subscribe`, the connection also receives events:

```
← {"method": "state.changed", "params": {"checkoutId", "open", "reviews", "activeReviews", "scopeRef", "revision"}}
```

Every checkout-scoped method takes `directory` (any path inside the checkout); the daemon
resolves the checkout's canonical root and current branch itself. Writes carry the version,
revision or reset epoch they were based on and are refused when stale. Error messages are
written for people.

## Methods

| Method | Params (besides `directory`) | Result |
|---|---|---|
| `status` / `hello` | — | protocol, version, pid, binary, socket, database |
| `subscribe` | — | events on this connection |
| `state.get` | — | panel view: scope, revision, epoch, settings, reviews, findings, requests, dispatches |
| `finding.get` | `findingId` | one finding in full, plus `excerpt` (Markdown to copy) |
| `finding.history` | `findingId` | recent commits touching its lines |
| `finding.resolve` | `expectedCheckoutId, expectedEpoch, actionId, findings[{findingId, expectedVersion}], actor?, note?` | per-finding results |
| `finding.directive` | `findingId, expectedVersion, text, expectedEpoch?` | finding (empty text clears steering) |
| `finding.disposition` | `findingId, expectedVersion, state: ignored\|open, reason?` | finding |
| `finding.fixChoice` | `findingId, expectedVersion, choice: recommended\|steering` | finding |
| `finding.defer` | `findingId, expectedVersion, actionId, sessionId?, reason?` | `{path}` of the issue written under `docs/issues/` |
| `finding.assess` | `findingId, outcome: present\|absent\|unknown, note?, actor?` | finding (its `assessment`; state unchanged) |
| `finding.explain` | `findingId` | `{prompt}`: the short launch prompt of an agent that writes the finding's visual explainer |
| `finding.explainBrief` | `findingId, via?: cli\|tools` | `{brief}`: the full instructions and explainer format |
| `finding.explainPublish` | `findingId, spec, actor?` | `{outputs}`: the daemon reads the real code of every frame, renders the chosen outputs (`settings.explainerOutputs`: html, excalidraw, markdown) under `.code-beaver/explainers/` and keeps the explainer on the finding |
| `review.testPrompt` | `reviewId, indexes?` | `{prompt, title, indexes, commands}`: the agent prompt that runs a review's actionable testing advice |
| `finding.patchPreview` | `findingId` | `{findingId, findingVersion, diffHash, files[{file, before, after}], diff}` (sha256 before/after) |
| `finding.patchApply` | `sessionId, actionId, findingId, expectedVersion, diffHash, files, confirmed` | the patch attempt (`applied`, `failed`, `uncertain`); applied marks the finding fixed |
| `review.preview` | `scope, base?, range?, paths?` | captured source + per-file `+/−` (`base` overrides the checkout setting) |
| `review.start` | `sessionId, actionId, scope, base?, range?, paths?, expectedFingerprint?, instructions?, name?, agent?, host?, model?, intoSession?` | with `host`: queued for a companion of that host (refused when none serves the checkout) and announced by `review.queued`; | `{request, prompt}`: the host launches the reviewer with `prompt` |
| `review.launched` | `requestId, agent?, terminalId?, hostSessionId?, error?` | request (running, or uncertain with the error) |
| `review.brief` | `requestId` | `{brief}`: the reviewer's full instructions |
| `review.source` | `requestId` | the captured patch and files |
| `review.publish` | `requestId, fingerprint, report, patches?` | `{ids, reviewId, name, digest}` |
| `review.cancel` | `requestId, confirmed` | `{cancelled}` |
| `review.ended` | `requestId, reason?` | `{ended}` |
| `review.manage` | `reviewId, expectedRevision, name?, dissolve?` | review |
| `review.resolveAndDissolve` | `reviewId, actionId, expectedEpoch` | resolutions + review |
| `project.reviews` | — | `{projectId, reviews[]}`: every live review of the project (the repository, shared by all its worktrees and branches), newest first, each with `origin {branch, worktree, linkedWorktree, headCommit}`, `checkoutId`, `openFindings` and `current` (taken in this checkout) |
| `review.get` | `reviewId` | one review in full (report, frozen findings) |
| `review.claim` | `requestId` | the request, claimed by this connection (exactly one claimant; replays are idempotent) |
| `review.pending` | `host` | `{requests}` still waiting for a companion of that host |
| `checkout.document.get` | `checkoutId` (no `directory`) | `{document, revision}`: the stored checkout document as it is |
| `checkout.document.put` | `document, expectedRevision` (no `directory`) | compare-and-swap of a whole document written by a host plugin's own domain logic; refused unless `expectedRevision` is the stored revision (null: none) and the document's id matches its directory and branch |
| `review.export` | `reviewId, language?: en\|fr` | `{path, language}`: Markdown under `docs/reports/`, never overwriting (default language: the `reportLanguage` setting) |
| `review.refs` | — | branches, remote branches, tags |
| `dispatch.preview` | `ids, mode` | `{launches}`: exactly what `dispatch.prepare` would send; records nothing |
| `dispatch.prepare` | `sessionId, actionId, ids, versions, expectedEpoch, agent, mode: task\|plan\|check, model?` | `{record, launches[{findingIds, title, prompt}]}`; `check` asks the agent to run `code-beaver assess`, never to fix |
| `dispatch.launched` | `recordId, findingIds, terminalId?, error?` | ok |
| `dispatch.cancel` | `recordId, findingId?, confirmed` | `{terminals}` to close |
| `dispatch.status` | — | latest task per finding |
| `terminal.ended` | `terminalId, outcome?, excerpt?` | settles dispatch tasks and reviewer requests on that terminal |
| `settings.get` / `settings.update` | partial settings (`null` clears) | settings |
| `maintenance.inspect` / `maintenance.reset` | `token, confirmed` | inventory + token / new epoch |
| `data.purge` | `confirmed, expectedEpoch?` | new epoch |

## Review reports

A reviewer publishes one JSON object (`code-beaver review brief` prints the exact format):
`language` (`en`/`fr`, spelled-out names accepted), `summary`, `steering`, `changes`, `findings`
(ordered High → Medium → Low; closed set of fields), `testingAdvice` (each item plain text, or
`{label, command?, prompt?}` to run it or send it to an agent), optional `nextSteps`,
`clean`, `rootCauses`. The daemon fills `scope` from the captured source. Findings must cite
captured files (any existing file for a no-diff review).

A report reaches the daemon only through `review.publish`. A reviewer whose sandbox blocks the
socket has to run the command outside the sandbox; otherwise its review is not published, and the
request stays active until it is cancelled, ended or expires.

## Exact patches

A reviewer may attach a unified diff per finding (`patches: {"<finding index>": "<diff>"}` in
the report). Only text modifications of existing files are accepted; every context line must
match exactly (no fuzz, no offset); the files must still hash as previewed; each attempt is
recorded in `patchAttempts` before anything is written, and a lost outcome is settled from the
files' hashes, never rolled back.

## Hosts and companions

Host plugins announce themselves on their connection; the registry lives in memory and an entry
disappears with its connection (no timers, no polling).

| Method / event | Params | Result |
|---|---|---|
| `host.register` | `host` (`orca`, `opencode`, …) and any of `version, companion, directories, workspaces, agents, models, sessions` | `{connection}` |
| `host.update` | any registered field | `{connection}` |
| `hosts.list` | — | `{hosts, connection}` |
| event `hosts.changed` | `{hosts}` | on register, update and disconnect |
| event `review.queued` | `{requestId, host, directory, checkoutId}` | a review waits for a companion |

Orca's worker registers `orca` with its workspaces (it runs only while the plugin is enabled);
the opencode plugin registers `opencode` with its checkout, sessions and agents, and sets
`companion: true` while it serves Orca. A request's `sessionId` is the session that asked for it;
the host session running the reviewer is `hostSessionId`, and `claimant` is the connection that
claimed it.
