/**
 * useWaLogin: state machine of the WhatsApp login (QR or pairing code) on top of the wa:login* IPC and 'wa:event'.
 * Events carry accountId = loginId; events that arrive before the invoke returns its loginId are buffered.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { waIpc } from '@/lib/whatsapp/waIpc';
import ipc from '@/lib/ipc';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useAppStore } from '@/store/app/appStore';
import { tr } from '../../../../../shared/i18n';
import { classifyWaLoginError, type WaLoginError } from './waLoginErrors';

export type WaHistoryDepth = 'recent' | 'full';
export type WaLoginPhase = 'idle' | 'starting' | 'qr' | 'code' | 'paired' | 'passkey' | 'success' | 'error';

export interface WaLoginStartOptions {
  proxyId?: number | null;
  historyDepth?: WaHistoryDepth;
}

export interface WaLoginState {
  phase: WaLoginPhase;
  /** Raw QR string to draw. */
  qr: string;
  /** Seconds until the shown QR expires (0 when no QR). */
  secondsLeft: number;
  /** 8-character pairing code. */
  pairCode: string;
  phone: string;
  passkey: { code: string; needsConfirm: boolean } | null;
  error: WaLoginError | null;
}

const INITIAL: WaLoginState = { phase: 'idle', qr: '', secondsLeft: 0, pairCode: '', phone: '', passkey: null, error: null };
const DEFAULT_QR_MS = 20_000;

interface WaEvt { type: string; accountId: string; data?: any }

function historyPayload(depth?: WaHistoryDepth) {
  return depth === 'full' ? { fullHistory: true } : {};
}

export function useWaLogin(onSuccess: () => void) {
  const [state, setState] = useState<WaLoginState>(INITIAL);
  const loginIdRef = useRef<string | null>(null);
  const startingRef = useRef(false);
  const bufferRef = useRef<WaEvt[]>([]);
  const expiresAtRef = useRef(0);
  const onSuccessRef = useRef(onSuccess);
  onSuccessRef.current = onSuccess;
  const phaseRef = useRef<WaLoginPhase>('idle');
  // Bumped by every start and cancel: a slow invoke of an older attempt must not take over
  const seqRef = useRef(0);

  const patch = useCallback((next: Partial<WaLoginState>) => {
    if (next.phase) phaseRef.current = next.phase;
    setState((s) => ({ ...s, ...next }));
  }, []);

  const fail = useCallback((input: any) => {
    expiresAtRef.current = 0;
    patch({ phase: 'error', qr: '', secondsLeft: 0, error: classifyWaLoginError(input) });
  }, [patch]);

  const refreshAccounts = useCallback(async () => {
    try {
      const res = await ipc.login?.getAccounts();
      if (res?.accounts?.length) useAccountStore.getState().setAccounts(res.accounts);
    } catch { /* the account list also reloads from account events */ }
  }, []);

  const handle = useCallback((evt: WaEvt) => {
    const d = evt.data || {};
    switch (evt.type) {
      case 'qr':
        expiresAtRef.current = Date.now() + (Number(d.timeoutMs) > 0 ? Number(d.timeoutMs) : DEFAULT_QR_MS);
        patch({ phase: 'qr', qr: String(d.code || ''), secondsLeft: Math.ceil((expiresAtRef.current - Date.now()) / 1000), error: null });
        break;
      case 'paired':
        expiresAtRef.current = 0;
        patch({ phase: 'paired', qr: '', secondsLeft: 0, phone: String(d.phone || '') });
        break;
      case 'passkeyRequest':
        patch({ phase: 'passkey', passkey: { code: '', needsConfirm: false } });
        break;
      case 'passkeyConfirmation':
        patch({ phase: 'passkey', passkey: { code: String(d.code || ''), needsConfirm: true } });
        break;
      case 'pairError':
        // Non fatal: the same QR or code keeps working, so only fatal errors end the attempt
        if (d.fatal) fail(d);
        break;
      case 'loginFailed':
        fail(d);
        break;
      case 'loginSuccess':
        expiresAtRef.current = 0;
        patch({ phase: 'success', qr: '', secondsLeft: 0, phone: String(d.phone || '') });
        useAppStore.getState().showNotification(tr('Đã thêm tài khoản WhatsApp'), 'success');
        void refreshAccounts().then(() => setTimeout(refreshAccounts, 2000));
        setTimeout(() => onSuccessRef.current(), 1200);
        break;
      default:
        break;
    }
  }, [patch, fail, refreshAccounts]);

  // One subscription for the whole life of the tab
  useEffect(() => {
    const off = waIpc.onEvent((evt) => {
      const e = evt as WaEvt;
      if (loginIdRef.current == null) {
        if (startingRef.current) bufferRef.current.push(e);
        return;
      }
      if (e.accountId === loginIdRef.current) handle(e);
    });
    return () => {
      off();
      // Leaving the tab (modal closed, tab switched) drops an unfinished login so no pending session is left behind
      const id = loginIdRef.current;
      const ph = phaseRef.current;
      if (id && ph !== 'success' && ph !== 'paired') waIpc.call('loginCancel', { loginId: id }).catch(() => {});
    };
  }, [handle]);

  // Countdown of the QR
  useEffect(() => {
    if (state.phase !== 'qr') return undefined;
    const timer = setInterval(() => {
      const left = Math.max(0, Math.ceil((expiresAtRef.current - Date.now()) / 1000));
      setState((s) => (s.phase === 'qr' ? { ...s, secondsLeft: left } : s));
    }, 1000);
    return () => clearInterval(timer);
  }, [state.phase]);

  const begin = useCallback(async (run: () => Promise<any>, phase: WaLoginPhase) => {
    // A restart cancels the previous attempt first
    const seq = ++seqRef.current;
    const prev = loginIdRef.current;
    loginIdRef.current = null;
    if (prev) await waIpc.call('loginCancel', { loginId: prev }).catch(() => {});
    bufferRef.current = [];
    startingRef.current = true;
    expiresAtRef.current = 0;
    setState({ ...INITIAL, phase: 'starting' });
    phaseRef.current = 'starting';
    try {
      const res = await run();
      if (seq !== seqRef.current) {
        if (res?.loginId) waIpc.call('loginCancel', { loginId: res.loginId }).catch(() => {});
        return;
      }
      if (!res?.success) { fail(res); return; }
      loginIdRef.current = String(res.loginId || '');
      if (phase === 'code') patch({ phase: 'code', pairCode: String(res.code || '') });
      const buffered = bufferRef.current.filter((e) => e.accountId === loginIdRef.current);
      bufferRef.current = [];
      buffered.forEach(handle);
    } catch (err: any) {
      if (seq === seqRef.current) fail({ message: err?.message || String(err) });
    } finally {
      if (seq === seqRef.current) startingRef.current = false;
    }
  }, [fail, handle, patch]);

  const startQr = useCallback((opts: WaLoginStartOptions = {}) =>
    begin(() => waIpc.call('loginQR', { proxyId: opts.proxyId ?? undefined, ...historyPayload(opts.historyDepth) }), 'qr'), [begin]);

  const startPhone = useCallback((phone: string, opts: WaLoginStartOptions = {}) =>
    begin(() => waIpc.call('loginPhone', { phone, proxyId: opts.proxyId ?? undefined, ...historyPayload(opts.historyDepth) }), 'code'), [begin]);

  const confirmPasskey = useCallback(async () => {
    const id = loginIdRef.current;
    if (!id) return;
    const res = await waIpc.call('loginPasskey', { loginId: id, confirm: true }).catch((e: any) => ({ success: false, error: e?.message }));
    if (!res?.success) fail(res);
  }, [fail]);

  /** Huỷ: cancels the running login and goes back to idle. */
  const cancel = useCallback(async () => {
    seqRef.current++;
    const id = loginIdRef.current;
    loginIdRef.current = null;
    expiresAtRef.current = 0;
    setState(INITIAL);
    phaseRef.current = 'idle';
    await waIpc.call('loginCancel', id ? { loginId: id } : {}).catch(() => {});
  }, []);

  return { state, startQr, startPhone, confirmPasskey, cancel };
}
