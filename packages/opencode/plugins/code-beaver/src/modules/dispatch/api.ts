// The dispatch module's published surface. Other modules import only this file.
export { resolveAgentRoles, agentEdits } from "./domain/agent-roles.ts"
export { createDispatchService, type DispatchServicePorts } from "./application/dispatch-service.ts"
export type {
  DispatchModelSource,
  DispatchPorts,
  DispatchSendInput,
  Enqueue,
} from "./application/commands/send-dispatch.ts"
export {
  startPlanDispatch,
  type PlanChannel,
  type PlanDispatchPorts,
} from "./application/commands/send-plan-dispatch.ts"
export {
  DISPATCH_PACKET_KIND,
  buildDispatchPacket,
  planDispatchPrompt,
  renderTfdPackets,
  taskPrompt,
  taskTitle,
  type DispatchPacket,
  type DispatchPacketFinding,
} from "./domain/dispatch-packet.ts"
export type { TaskRunHandle, TaskRunResult, TaskRunSpec, TaskRunner } from "./ports/task-runner.ts"
export type { ModelCatalog, ModelCatalogEntry } from "./ports/model-catalog.ts"
export { dispatchModels, type ModelCatalogResult } from "./application/queries/model-catalog.ts"
export {
  ToolDispatchError,
  TOOL_DISPATCH_MAX_TEXT,
  type ToolDispatchErrorCode,
  type ToolDispatchInput,
  type ToolDispatchResult,
} from "./application/commands/tool-dispatch.ts"
export { orcaCounts, orcaTitle, type OrcaWatchInput, type OrcaWatchResult } from "./application/queries/orca-watch.ts"
export type { OrcaTask, OrcaTasks } from "./ports/orca-tasks.ts"
