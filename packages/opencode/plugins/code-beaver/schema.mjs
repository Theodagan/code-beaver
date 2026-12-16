export const text = { type: "string", minLength: 1 }
export const strings = { type: "array", items: text }
export const scopeSchema = { type: "object", properties: { mode: { enum: ["working-tree", "branch", "commit"] }, range: text, label: text, branch: text, baseBranch: text, paths: strings }, required: ["mode"], additionalProperties: false }
export const findingSchema = { type: "object", properties: { file: text, line: { type: ["number", "string"] }, severity: { enum: ["High", "Medium", "Low"] }, title: text, type: { enum: ["bug", "security", "logic", "standards", "unspecified"] }, context: text, problem: text, violation: text, fix_suggestion: text, fixLanguage: text }, required: ["file", "line", "severity", "title", "context", "problem", "violation", "fix_suggestion"], additionalProperties: false }
export const reportSchema = { type: "object", properties: {
  scope: scopeSchema, language: { enum: ["en", "fr"] }, date: text, summary: text,
  steering: { type: "object", properties: { detected: { type: "boolean" }, files: strings, status: { enum: ["Pass", "Fail", "Warn"] }, note: text }, required: ["detected", "files", "status"], additionalProperties: false },
  changes: { type: "array", items: { type: "object", properties: { file: text, purpose: text }, required: ["file", "purpose"], additionalProperties: false } },
  findings: { type: "array", items: findingSchema }, clean: { type: "object", properties: { statement: text }, required: ["statement"], additionalProperties: false }, testingAdvice: { type: "array", items: { anyOf: [text, { type: "object", properties: { label: text, command: text, prompt: text }, required: ["label"], additionalProperties: false }] } }, nextSteps: strings,
}, required: ["scope", "language", "summary", "steering", "changes", "findings"], additionalProperties: false }
export const objectInput = (properties, required = Object.keys(properties)) => ({ type: "object", properties, required, additionalProperties: false })
findingSchema.properties.risks = { type: "array", minItems: 1, items: text }
reportSchema.properties.rootCauses = { type: "array", items: objectInput({ summary: text, findingIndexes: { type: "array", minItems: 2, uniqueItems: true, items: { type: "integer", minimum: 0 } } }) }
