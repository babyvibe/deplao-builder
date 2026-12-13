/** Error codes of protocol v3 plus the client-side codes. */
export const BRIDGE_CONTRACT_CODES = [
  'BAD_REQUEST', 'UNKNOWN_METHOD', 'NOT_LOGGED_IN', 'NOT_CONNECTED', 'AUTH_EXPIRED', 'CHECKPOINT',
  'TEMP_BANNED', 'RATE_LIMITED', 'NOT_FOUND', 'UNSUPPORTED', 'TIMEOUT', 'FILE_INVALID',
  'FILE_TOO_LARGE', 'NETWORK', 'INTERNAL',
] as const;

export type BridgeContractCode = typeof BRIDGE_CONTRACT_CODES[number];
/** Client-side codes: process gone, not started, handshake refused, request aborted by the caller. */
export type BridgeClientCode = 'PROCESS_EXITED' | 'NOT_STARTED' | 'HANDSHAKE_FAILED' | 'ABORTED';
export type BridgeErrorCode = BridgeContractCode | BridgeClientCode;

export class BridgeError extends Error {
  readonly code: BridgeErrorCode;
  readonly method: string;

  constructor(code: BridgeErrorCode, message: string, method = '') {
    super(message);
    this.name = 'BridgeError';
    this.code = code;
    this.method = method;
  }
}

/** Map an unknown errorCode from the bridge onto the contract (unknown -> INTERNAL). */
export function normalizeBridgeCode(code: unknown): BridgeContractCode {
  return (BRIDGE_CONTRACT_CODES as readonly string[]).includes(String(code))
    ? (code as BridgeContractCode)
    : 'INTERNAL';
}

export function isBridgeError(err: unknown, code?: BridgeErrorCode): err is BridgeError {
  return err instanceof BridgeError && (code === undefined || err.code === code);
}
