// The maintenance module's published surface. Other modules import only this file.
export { createMaintenanceService, type MaintenancePorts } from "./application/maintenance-service.ts"
export type { LegacyStorage, StorageEntry } from "./ports/legacy-storage.ts"
