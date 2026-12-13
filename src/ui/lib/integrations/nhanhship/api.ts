/**
 * Renderer calls of the Ship Nhanh adapter (main process) and of the connection IPC.
 *
 * Adapter errors come back from IPC as `{ success: false, error, data: { success:false, code, retryAfter?, fees?, messages? } }`:
 * the error code lives in `data`, the Vietnamese sentence (already built by shipErrorMessage) is `error` / `data.error`.
 */
import ipc from '@/lib/ipc';
import { shipErrorMessage } from '../../../../shared/integrations/nhanhship/errors';
import { NHANH_SHIP_TYPE } from '../../../../shared/integrations/nhanhship/constants';
import type { NhanhShipState, ShipFees } from '../../../../shared/integrations/nhanhship/types';
import { tr } from '../../../../shared/i18n';

export interface ShipCallError {
  code: string;
  message: string;
  httpStatus?: number;
  retryAfter?: number;
  fees?: ShipFees;
  messages?: unknown;
}

export type ShipCallResult<T> = { ok: true; data: T } | { ok: false; error: ShipCallError };

/** Error codes that mean the connection itself is gone: the store refreshes the connection state when one comes back. */
export const SHIP_CONNECTION_ERROR_CODES = [
  'NEEDS_RECONNECT',
  'INVALID_SHIP_KEY',
  'CONNECTION_LOCKED',
  'CONNECTION_DISCONNECTED',
] as const;

export function isShipConnectionErrorCode(code: string | null | undefined): boolean {
  return !!code && (SHIP_CONNECTION_ERROR_CODES as readonly string[]).includes(code);
}

let connectionErrorListener: ((code: string) => void) | null = null;

/** The store registers here: any action that reports a connection error asks for a fresh connection state. */
export function setShipConnectionErrorListener(listener: ((code: string) => void) | null): void {
  connectionErrorListener = listener;
}

/**
 * One adapter action (`integration:executeByType('nhanhship', action, params)`).
 * Never throws: a thrown / IPC error becomes `{ ok:false, error:{ code:'NHANH_UNAVAILABLE' } }`.
 */
export async function shipCall<T = any>(
  action: string,
  params: Record<string, unknown> = {},
): Promise<ShipCallResult<T>> {
  const api = ipc.integration;
  if (!api?.executeByType) {
    return { ok: false, error: { code: 'NHANH_UNAVAILABLE', message: shipErrorMessage({ code: 'NHANH_UNAVAILABLE' }) } };
  }
  let res: { success: boolean; data?: any; error?: string } | undefined;
  try {
    res = await api.executeByType(NHANH_SHIP_TYPE, action, params || {});
  } catch (e: any) {
    return { ok: false, error: { code: 'NHANH_UNAVAILABLE', message: shipErrorMessage({ code: 'NHANH_UNAVAILABLE', message: e?.message }) } };
  }

  const data = res?.data;
  const nestedFailed = !!data && typeof data === 'object' && data.success === false;
  if (res?.success && !nestedFailed) {
    return { ok: true, data: (data ?? {}) as T };
  }

  const nested = (data && typeof data === 'object' ? data : {}) as Record<string, any>;
  const code = String(nested.code ?? '');
  const message = typeof nested.error === 'string' && nested.error.trim()
    ? nested.error
    : shipErrorMessage({
      code,
      message: res?.error,
      retryAfter: nested.retryAfter,
      fees: nested.fees,
      messages: nested.messages,
    });

  const error: ShipCallError = { code, message };
  if (nested.httpStatus !== undefined) error.httpStatus = Number(nested.httpStatus);
  if (nested.retryAfter !== undefined) error.retryAfter = Number(nested.retryAfter);
  if (nested.fees) error.fees = nested.fees;
  if (nested.messages !== undefined) error.messages = nested.messages;

  if (isShipConnectionErrorCode(code)) connectionErrorListener?.(code);
  return { ok: false, error };
}

// ─── Connection IPC (nhanhship:*) ───────────────────────────────────────────

export interface ShipStateResult {
  success: boolean;
  state?: NhanhShipState;
  error?: string;
}

type ShipIpcMethod = 'getState' | 'connectStart' | 'connectReopen' | 'connectCancel' | 'disconnect' | 'refresh';

function callShipIpc(method: ShipIpcMethod): Promise<ShipStateResult> {
  const api = ipc.nhanhship;
  if (!api) return Promise.resolve({ success: false, error: tr('Ship Nhanh chưa sẵn sàng') });
  return api[method]();
}

export const shipState = (): Promise<ShipStateResult> => callShipIpc('getState');
export const shipConnectStart = (): Promise<ShipStateResult> => callShipIpc('connectStart');
export const shipConnectReopen = (): Promise<ShipStateResult> => callShipIpc('connectReopen');
export const shipConnectCancel = (): Promise<ShipStateResult> => callShipIpc('connectCancel');
export const shipDisconnect = (): Promise<ShipStateResult> => callShipIpc('disconnect');
export const shipRefresh = (): Promise<ShipStateResult> => callShipIpc('refresh');
