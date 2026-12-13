/**
 * Shared main-process client for protocol v3 bridges (WhatsApp, Instagram, echo).
 * Messenger keeps its own v2 client under services/facebook.
 */
export { findBridgeBinary, bridgeBinaryName } from './binaryPath';
export { BridgeError, BRIDGE_CONTRACT_CODES, normalizeBridgeCode, isBridgeError } from './BridgeError';
export type { BridgeErrorCode, BridgeContractCode, BridgeClientCode } from './BridgeError';
export {
  BridgeProcess, BRIDGE_PROTOCOL_VERSION, DEFAULT_REQUEST_TIMEOUT_MS, MAX_LINE_BYTES,
} from './BridgeProcess';
export type {
  BridgeEvent, BridgeHello, BridgeExitInfo, BridgeRequestOptions, BridgeProcessOptions,
} from './BridgeProcess';
export { BridgeSupervisor } from './BridgeSupervisor';
export type { BridgeStatus, BridgeStatusEvent, BridgeSupervisorOptions } from './BridgeSupervisor';
export { EventPipeline } from './EventPipeline';
export type { EventPriority, EventPipelineOptions, EventPipelineStats } from './EventPipeline';
export { BridgeStateStore, BridgeStateEncryptionError } from './BridgeStateStore';
export type { SafeStorageLike, BridgeStateStoreOptions } from './BridgeStateStore';
export { redactBridgeLog, maskPhone } from './redact';
export { stopAllBridges, resumeAllBridges, listSupervisors } from './registry';
