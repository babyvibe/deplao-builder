/**
 * Process options of the Instagram bridge (deplao-instagram-bridge, protocol v3) and the event priorities of its
 * EventPipeline. One process per account for chat, one temporary process per login wizard.
 */
import { findBridgeBinary } from '../../bridges/binaryPath';
import type { BridgeProcessOptions } from '../../bridges/BridgeProcess';
import type { EventPriority } from '../../bridges/EventPipeline';
import { tr } from '../../../shared/i18n';

export const IG_BRIDGE = 'instagram';
export const IG_BRIDGE_BINARY = 'deplao-instagram-bridge';
export const IG_BRIDGE_ENV = 'DEPLAO_INSTAGRAM_BIN';
/** Login RPCs wait up to 110 s for a step on the bridge side. */
export const IG_LOGIN_RPC_TIMEOUT_MS = 120_000;

export function findInstagramBridge(): string | null {
  return findBridgeBinary(IG_BRIDGE_BINARY, IG_BRIDGE_ENV, ['bridge-instagram']);
}

export class InstagramBridgeMissingError extends Error {
  readonly code = 'BRIDGE_MISSING';
  constructor() {
    super(tr('Thiếu thành phần kết nối Instagram. Hãy cài lại Deplao.'));
    this.name = 'InstagramBridgeMissingError';
  }
}

/** Options of one bridge process; throws InstagramBridgeMissingError when the binary is not found. */
export function instagramProcessOptions(name: string): BridgeProcessOptions {
  const binaryPath = findInstagramBridge();
  if (!binaryPath) throw new InstagramBridgeMissingError();
  return {
    name: `instagram:${name}`,
    binaryPath,
    expectedBridge: IG_BRIDGE,
    helloTimeoutMs: 15_000,
    stopTimeoutMs: 4_000,
  };
}

/**
 * Only typing and progress may be dropped under pressure: every other event carries data, and the seq id is saved
 * after the events before it, so a dropped message would be lost for good.
 */
const LOW_PRIORITY = new Set(['typing', 'backfillProgress']);

export function instagramEventPriority(type: string): EventPriority {
  return LOW_PRIORITY.has(type) ? 'low' : 'high';
}
