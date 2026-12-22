// What the opencode host needs to share its findings through the Code Beaver daemon and to
// serve Orca as a companion; hosts reach these only through main.
export { DaemonClient, findDaemonBinary, sharedDaemonPath, type DaemonEvent } from "../adapters/driven/daemon/daemon-client.ts"
export { ensureSharedDaemon } from "../adapters/driven/daemon/daemon-provision.ts"
export { createDaemonStorage } from "./daemon-storage.ts"
export { createCompanion, companionStatus, parseModelRef, type Companion, type CompanionSession } from "./companion.ts"
export { createCheckoutStore } from "../modules/findings/adapters/driven/checkout-store.adapter.ts"
export { createChatSession } from "../modules/reviews/adapters/driven/chat-session.adapter.ts"
