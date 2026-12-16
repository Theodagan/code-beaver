export interface ExplainFrame {
  file: string
  line: number
  endLine?: number
  role: "entry" | "call" | "data" | "check" | "failure" | "fix" | "test"
  title: string
  note?: string
}
export interface ExplainSpec {
  summary: string
  frames: ExplainFrame[]
  flow?: {
    nodes: { id: string; label: string; kind: "start" | "step" | "decision" | "failure" | "fix" | "external" }[]
    edges: { from: string; to: string; label?: string }[]
  }
  sequence?: { from: string; to: string; message: string }[]
  fix?: { summary: string; code?: string; language?: string }
  reproduce?: string[]
}
export interface ResolvedFrame extends ExplainFrame {
  start: number
  code: string[]
  language: string
}
export type ExplainerOutput = "html" | "excalidraw" | "markdown"
export interface ExplainerRecord {
  provenance?: ExplainProvenance
  spec: ExplainSpec
  frames: ResolvedFrame[]
  outputs: Partial<Record<ExplainerOutput, string>>
  actor: string
  createdAt: number
}
export interface ExplainProvenance {
  kind: "current-checkout"
  checkoutId: string
  epoch: number
  findingVersion: number
  sourceFingerprint: string
  requestedAt: number
}
export interface Explainer {
  brief(directory: string, findingId: string): Promise<string>
  publish(
    directory: string,
    findingId: string,
    spec: Record<string, unknown>,
    actor: string,
    requestID: string,
  ): Promise<{ outputs: Record<string, string> }>
}
