import { executeDeferredIssueWrite } from "../../../../../lib/deferred-issue-write-io.mjs"

const deferredIssueSchema = {
  type: "object",
  properties: {
    mode: {
      type: "string",
      enum: ["create", "replace", "validate"],
      description:
        "create: collision-safe new issue. replace: explicit atomic replacement. validate: read-only validation.",
    },
    filePath: { type: "string", description: "Existing docs/issues/<file>.md path required for replace and validate." },
    date: { type: "string", description: "ISO date used for create filenames. Defaults to today's UTC date." },
    title: { type: "string" },
    source: { type: "string" },
    severity: { type: "string", enum: ["High", "Medium", "Low", "unspecified"] },
    type: { type: "string", enum: ["bug", "security", "logic", "standards", "unspecified"] },
    file: { type: "string" },
    line: { type: "string" },
    problem: { type: "string" },
    context: { type: "string" },
    violation: { type: "string" },
    fixSuggestion: { type: "string" },
  },
  required: ["mode"],
  additionalProperties: false,
}

// Standalone filesystem utility: deliberately has no findings/session dependency.
export function createDeferredIssueTool(directory) {
  return {
    name: "deferred_issue_write",
    description: "Render, validate, and safely write deferred review findings under docs/issues.",
    input: deferredIssueSchema,
    async execute(input) {
      const text = await executeDeferredIssueWrite(input, directory)
      return { content: text }
    },
  }
}
