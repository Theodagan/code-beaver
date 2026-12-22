# Public extraction and hidden planning handoff

Status: extraction decisions accepted on 2026-12-16. Plan dispatch retains the existing hidden handoff; no provider abstraction is required.

## Accepted boundary

- Public agents are `Sherlock`, `debug`, and `hound`. Existing personal definitions can remain as `legacy-Sherlock`, `legacy-debug`, and `legacy-hound`; installation refuses conflicts.
- No findings migration is required. Old storage is neither imported nor deleted automatically.
- The OpenCode server must run its native capabilities without the daemon. If connected, it shares checkout documents and events with Orca's daemon. Native finding Explain is independent of any external review provider.
- One effective-settings resolver supplies JSON defaults and checkout overrides to services. Defaults remain private to the configured host and are not persisted as checkout overrides.
- Public skills: seven `code-beaver-*` review skills, `code-beaver-explain`, `stormy-brainstorm`, `orca-cli`, `common-ask-tui`, `permission-denied-fallback`.
- Private skills: standalone `explain`, visual-explainer, Plannotator's suite, document/prototype skills, Diffity and other personal workflows. Private JSON grants make them available to Sherlock; private files supply the associated instructions.
- Public prompts remain updateable. `options.agentInstructions` appends private files to the selected agent's request context; it does not replace the agent prompt or grant tools.
- Models, provider credentials, personal filesystem grants, banners and optional private helper policies stay outside the public package. Actual model configuration is deferred.

## Accepted planning handoff

The user's clarified requirement is the existing Plan dispatch behavior. Code Beaver captures the selected findings and their chosen fixes, then hands them to an agent with instructions to create an implementation plan. The selected agent owns planning and any later approval workflow through its own instructions and configuration.

The private and public `send-plan-dispatch.ts` implementations were compared directly and were identical. Viewer-related code found on disk is not evidence that Plan dispatch invokes a viewer. The earlier provider alternatives overextended the extraction scope and are withdrawn.

### Dispatch contract

1. Validate confirmation, checkout/reset identity, selected finding versions and open states.
2. Build the `code-beaver-dispatch/v1` packet from that selection. Recommended fixes use the finding's proposed fix; steering uses the saved user text verbatim.
3. Switch the existing conversation to the configured planning agent (`planAgent`) and chosen model.
4. Keep the planning packet in the plugin's storage and splice it, through the server's context and compaction hooks, right after its visible dispatch line in every model request of that session. It never becomes a persisted user/synthetic chat message.
5. Send only a short visible acknowledgement, such as `Dispatching 2 findings to plan (dispatch 3f9a1c).` The reference makes the line unique so each packet follows its own dispatch.
6. Instruct the agent to create an implementation plan and follow its normal planning/approval workflow. The handoff does not implement changes, dispatch workers or resolve findings.

The outer planning instruction explicitly identifies the task blocks as planning inputs; implementation-oriented wording inside a fix packet does not authorize executing those steps. No Code Beaver-to-Plannotator integration, plan approval provider, additional viewer, or child planning session is introduced.

### Visibility and lifetime

“Hidden” means the packet is not posted or persisted as chat content. It remains model input; the agent's eventual answer can discuss the selected findings. This is not a secrecy boundary against model-request diagnostics.

OpenCode rebuilds each model request from the saved conversation, so a packet added to one request only is gone from Plan's next step and from every later turn (confirmed with a live probe on 2026-12-22: Plan lost the findings after its first tool call or question). The packet is therefore kept per session in the plugin's own storage (the latest 20 per session) and spliced after its dispatch line on every request, including compaction, so the summary keeps it. Reverting or compacting away the line drops its packet.

### Retrieval tool alternative

A new packet-reading tool is unnecessary for the current UI dispatch. It would add durable packet storage, scoped handles, expiry/version behavior and a defined tool-result visibility contract. Tool output can appear in the transcript, so retrieval alone does not achieve the same chat behavior.

Such a tool can be considered separately if agents need to recover a frozen dispatch after context loss. It must not be a prerequisite for the existing planning handoff.

### Regression checks

The dispatch suite covers the hidden channel, visible one-line acknowledgement, selected agent/model, stale/reset/closed selection rejection and idempotent retries. A mixed-selection test additionally verifies recommended fixes, multiline steering preserved verbatim, exclusion of unselected findings, and unchanged finding dispositions. The only runtime adjustment in this clarification is making the planning-only instruction explicit; packet selection and transport remain the existing implementation.

## Extraction validation

The accepted changes are implemented in the working tree; no active personal configuration was installed.

- Typecheck and whitespace checks pass.
- OpenCode TUI/server suites: 432 passed, one opt-in installed-TUI check skipped.
- Node suites: 26 passed, six opt-in checks skipped in the normal run.
- Shared UI and architecture suites: 11 and 16 passed.
- Daemon/fleet suites: 15 passed, including server-native explainer publication read by the daemon and daemon publication read back by the plugin.
- Native agent host check: one passed, covering public identities and native JSON model/permission merging.
- Orca panel/worker tests: 17 passed.
- Disposable daemon/CLI end-to-end harness: all checks passed.

Targeted tests cover private instruction-file loading and selected-agent context injection. A live model-driven round-trip through the complete personal presentation stack remains an activation check. Generated `.code-beaver/` artifacts are excluded from both snapshot identities and captured patches, matching the daemon's source boundary.
