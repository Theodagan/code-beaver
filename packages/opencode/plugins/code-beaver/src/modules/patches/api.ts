// The patches module's published surface. Other modules import only this file.
export { createPatchService, type PatchPorts } from "./application/patch-service.ts"
export type { PatchApplier, PatchFilePreview } from "./ports/patch-applier.ts"
