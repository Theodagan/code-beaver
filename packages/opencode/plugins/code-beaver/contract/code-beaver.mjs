// Code Beaver's public RPC contract: the only surface other plugins (and Code Beaver's
// own TUI) may import. Plain data built by the shared kernel; no SDK, Zod or Effect.
// Host adapters pass `codeBeaverV2Rpc` to `ctx.rpc.register` / `ctx.client.rpc` as is.

import { defineContract } from "../../shared/kernel/contract.mjs"

/** Fenced-code language of the per-finding navigation anchors in published report Markdown. */
export const FINDING_ANCHOR_LANGUAGE = "code-beaver-finding"
/** Kind of the agent-neutral packet used for planning handoffs and finding tasks. */
export const DISPATCH_PACKET_KIND = "code-beaver-dispatch/v1"

const string = { type: "string", minLength: 1 }
const optionalText = { type: "string" }
const integer = { type: "integer", minimum: 0 }
const output = { type: "object", additionalProperties: true }
const session = { sessionID: string }
const write = { ...session, expectedRevision: integer }
const confirmed = { const: true }

export const codeBeaverV2Rpc = defineContract({
  id: "code-beaver-v2",
  version: "5.0.0",
  methods: {
    "legacy.get": (s) => ({ input: s.object(session), output }),
    "finding.history": (s) => ({ input: s.object({ ...session, findingId: string }), output }),
    "finding.check": (s) => ({
      input: s.object({ ...session, actionID: string, findingId: string, reviewId: string }, ["sessionID", "actionID"]),
      output,
    }),
    "report.export": (s) => ({
      input: s.object(
        {
          ...session,
          language: { enum: ["english", "french"] },
          reviewId: string,
        },
        ["sessionID"],
      ),
      output,
    }),
    // A multi-selection of checkout findings (any state, e.g. resolved) exported as one document.
    "findings.export": (s) => ({
      input: s.object(
        {
          ...session,
          language: { enum: ["english", "french"] },
          findingIds: { type: "array", minItems: 1, uniqueItems: true, items: string },
        },
        ["sessionID", "findingIds"],
      ),
      output,
    }),
    "state.get": (s) => ({ input: s.object(session), output }),
    "review.start": (s) => ({
      input: s.object(
        {
          ...session,
          actionID: string,
          scope: { enum: ["all-vs-base", "uncommitted", "committed-vs-base", "range", "conversation"] },
          range: { type: "string" },
          paths: { type: "array", items: string, minItems: 1 },
          expectedFingerprint: string,
          // The launcher's optional FOCUS text, queued with the review prompt.
          instructions: { type: "string", maxLength: 4000 },
          name: { type: "string", minLength: 1, maxLength: 200 },
        },
        ["sessionID", "actionID", "scope"],
      ),
      output,
    }),
    "review.preview": (s) => ({
      input: s.object(
        {
          ...session,
          scope: { enum: ["all-vs-base", "uncommitted", "committed-vs-base", "range"] },
          range: string,
          paths: { type: "array", minItems: 1, items: string },
        },
        ["sessionID", "scope"],
      ),
      output,
    }),
    "review.cancel": (s) => ({ input: s.object({ ...session, requestID: string, confirmed }), output }),
    "review.rename": (s) => ({
      input: s.object({ ...write, reviewId: string, name: { ...string, maxLength: 200 } }),
      output,
    }),
    "review.dissolve": (s) => ({ input: s.object({ ...write, reviewId: string }), output }),
    "review.resolveAndDissolve": (s) => ({
      input: s.object({ ...write, reviewId: string, actionID: string }),
      output,
    }),
    "finding.resolve": (s) => ({
      input: s.object(
        {
          ...session,
          findingId: string,
          expectedVersion: integer,
          actionID: string,
          reason: optionalText,
        },
        ["sessionID", "findingId", "expectedVersion", "actionID"],
      ),
      output,
    }),
    "finding.directive": (s) => ({
      input: s.object(
        {
          ...write,
          expectedEpoch: integer,
          findingId: string,
          kind: { enum: ["proposed", "custom"] },
          text: optionalText,
        },
        ["sessionID", "expectedRevision", "findingId", "kind", "text"],
      ),
      output,
    }),
    "finding.disposition": (s) => ({
      input: s.object(
        {
          ...write,
          findingId: string,
          expectedVersion: integer,
          state: { enum: ["ignored", "open"] },
          reason: { type: "string" },
        },
        ["sessionID", "expectedRevision", "findingId", "expectedVersion", "state"],
      ),
      output,
    }),
    "settings.get": (s) => ({ input: s.object(session), output }),
    "settings.update": (s) => ({
      input: s.object(
        {
          ...write,
           reviewerId: { type: "string" },
           planAgent: { type: "string" },
           taskAgent: { type: "string" },
           fixNowAgent: { type: "string" },
          base: { type: "string" },
          display: s.object({ mascot: { type: "boolean" }, motion: { type: "boolean" } }, []),
          reportLanguage: { enum: ["english", "french"] },
          findingRetentionDays: { type: "integer", minimum: 1 },
          reviewDissolveDays: { type: "integer", minimum: 1 },
          dispatchModelProviders: { type: "array", items: string },
          explainerOutputs: { type: "array", minItems: 1, uniqueItems: true, items: { enum: ["html", "excalidraw", "markdown"] } },
        },
        ["sessionID", "expectedRevision", "base"],
      ),
      output,
    }),
    "dispatch.models": (s) => ({ input: s.object(session), output }),
    "data.purge": (s) => ({ input: s.object({ ...session, confirmed }), output }),
    "finding.fixChoice": (s) => ({
      input: s.object({
        ...session,
        findingId: string,
        choice: { enum: ["recommended", "steering"] },
        expectedVersion: integer,
      }),
      output,
    }),
    "dispatch.send": (s) => ({
      input: s.object(
        {
          ...session,
          actionID: string,
          agent: { type: "string", minLength: 1 },
          model: s.object({ providerID: string, modelID: string, variant: string }, ["providerID", "modelID"]),
          ids: { type: "array", minItems: 1, uniqueItems: true, items: string },
          expectedVersions: { type: "object", additionalProperties: integer },
          expectedEpoch: integer,
          confirmed,
        },
        ["sessionID", "actionID", "agent", "ids", "expectedVersions", "confirmed"],
      ),
      output,
    }),
    "dispatch.sendPlan": (s) => ({
      input: s.object(
        {
          ...session,
          actionID: string,
          model: s.object({ providerID: string, modelID: string, variant: string }, ["providerID", "modelID"]),
          ids: { type: "array", minItems: 1, uniqueItems: true, items: string },
          expectedVersions: { type: "object", additionalProperties: integer },
          expectedEpoch: integer,
          confirmed,
        },
        ["sessionID", "actionID", "ids", "expectedVersions", "confirmed"],
      ),
      output,
    }),
    "dispatch.cancel": (s) => ({
      input: s.object({ ...session, dispatchId: string, findingId: string, confirmed }, [
        "sessionID",
        "dispatchId",
        "confirmed",
      ]),
      output,
    }),
    "dispatch.model": (s) => ({
      input: s.object({ ...session, agent: { type: "string", minLength: 1 } }, ["sessionID", "agent"]),
      output,
    }),
    "dispatch.status": (s) => ({ input: s.object(session), output }),
    "git.refs": (s) => ({ input: s.object(session), output }),
    "patch.preview": (s) => ({ input: s.object({ ...session, findingId: string }), output }),
    "patch.apply": (s) => ({
      input: s.object({
        ...session,
        actionID: string,
        findingId: string,
        expectedVersion: integer,
        diffHash: string,
        files: { type: "array", minItems: 1, items: s.object({ file: string, before: string, after: string }) },
        confirmed,
      }),
      output,
    }),
    "patch.recover": (s) => ({ input: s.object({ ...session, attemptID: string }), output }),
    "finding.defer": (s) => ({
      input: s.object(
        {
          ...session,
          findingId: string,
          expectedVersion: integer,
          actionID: string,
          reason: optionalText,
          confirmed,
        },
        ["sessionID", "findingId", "expectedVersion", "actionID", "confirmed"],
      ),
      output,
    }),
    // The instructions for an agent to write a finding's visual explainer (rendered by the daemon).
    "explain.brief": (s) => ({ input: s.object({ ...session, findingId: string }), output }),
    "maintenance.inspect": (s) => ({ input: s.object(session), output }),
    "maintenance.reset": (s) => ({
      input: s.object({ ...session, token: string, confirmedLegacyReset: confirmed }),
      output,
    }),
    "maintenance.stop-legacy": (s) => ({
      input: s.object({ ...session, legacySessionID: string, assignmentID: string, confirmed }),
      output,
    }),
  },
  events: {
    "state.changed": (s) => s.object({ ...session, checkoutId: string }, ["sessionID"]),
  },
})

export const codeBeaverContract = codeBeaverV2Rpc
// Optional for older clients; current TUI always sends the scope it displayed.
for (const [name, method] of Object.entries(codeBeaverV2Rpc.methods)) {
  if (name !== "describe") {
    method.input.properties.expectedCheckoutId = string
    method.input.properties.expectedEpoch = integer
  }
}
