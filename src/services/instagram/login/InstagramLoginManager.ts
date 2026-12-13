/**
 * Instagram login wizard (main process): one temporary bridge process per wizard, steps relayed to the renderer
 * unchanged in the Messenger wizard shape ({success, sessionId, step, waiting?, cancelled?, ended?, expired?, error?}).
 *
 * - start: spawns the bridge, applies the proxy, then either runs loginStart (username + password given) or returns the
 *   credentials step so the wizard asks for them first;
 * - submit / wait / back / runWebStep / cancel map to loginSubmit / loginSubmit {} / loginBack / cookies step / loginCancel;
 * - per the contract any bridge error ends the flow: the process is stopped and the answer carries `ended: true`;
 * - on `complete` the process is stopped and onComplete saves the account + state and starts the account's bridge.
 *
 * Electron-free (the verification window runner is passed in) so it can be unit-tested with a fake bridge.
 */
import crypto from 'crypto';
import Logger from '../../../utils/Logger';
import { tr } from '../../../shared/i18n';
import { describeIgError, igErrorReason } from '../../../shared/instagram/loginReasons';
import type { IgLoginAccount, IgLoginResult, IgLoginStep, IgSessionState } from '../../../models/instagram';
import { IG_LOGIN_RPC_TIMEOUT_MS } from '../bridge/instagramBridge';

/** The BridgeProcess methods the wizard uses. */
export interface IgLoginProcess {
  start(): Promise<unknown>;
  request<T = any>(method: string, params?: Record<string, any>, opts?: { timeoutMs?: number }): Promise<T>;
  stop(): Promise<void>;
  readonly running: boolean;
}

export interface IgLoginCompleteInfo {
  account: IgLoginAccount;
  state: IgSessionState;
  proxyId: number | null | undefined;
}

export interface IgLoginCompleteResult {
  accountId: string;
  name: string;
  username: string;
  avatarUrl: string;
}

export interface IgLoginManagerDeps {
  createProcess: () => IgLoginProcess;
  /** Proxy URL of a proxy id; null = the proxy does not exist. undefined / null id = direct. */
  proxyUrlFor: (proxyId: number) => string | null;
  onComplete: (info: IgLoginCompleteInfo) => Promise<IgLoginCompleteResult>;
  /** Idle wizard lifetime before it is dropped (default 15 min). */
  idleTtlMs?: number;
}

export interface IgLoginAnswer {
  success: boolean;
  sessionId?: string;
  step?: IgLoginStep;
  /** display_and_wait: the approval is still pending, call wait again. */
  waiting?: boolean;
  /** The step was interrupted by cancel / "Thử cách khác". */
  cancelled?: boolean;
  /** The flow is over (bridge error): start again. */
  ended?: boolean;
  /** The wizard no longer exists (timed out, cancelled, process gone). */
  expired?: boolean;
  complete?: boolean;
  accountId?: string;
  name?: string;
  username?: string;
  avatarUrl?: string;
  error?: string;
  /** Bridge reason id of the error (e.g. code_rejected, checkpoint_required). */
  reason?: string;
  /** Protocol error code (CHECKPOINT, RATE_LIMITED...). */
  code?: string;
}

interface Session {
  id: string;
  proc: IgLoginProcess;
  proxyId: number | null | undefined;
  proxyUrl: string;
  step: IgLoginStep | null;
  /** The credentials step is local: the bridge flow has not started yet. */
  credentialsPending: boolean;
  touchedAt: number;
  timer: ReturnType<typeof setTimeout> | null;
}

export const IG_CREDENTIALS_STEP_ID = 'fi.mau.meta.instagram.credentials';

/** Same shape as the bridge's own credentials step, so the wizard renders it the same way. */
export function credentialsStep(): IgLoginStep {
  return {
    type: 'user_input',
    step_id: IG_CREDENTIALS_STEP_ID,
    instructions: 'Enter your Instagram username and password',
    reason: 'credentials_missing',
    user_input: {
      fields: [
        { id: 'username', name: 'Username', type: 'username' },
        { id: 'password', name: 'Password', type: 'password' },
      ],
    },
  };
}

const MAX_INPUT_VALUE = 4096;

/** Plain string map only (no prototype tricks, bounded size). */
function cleanInput(input: unknown): Record<string, string> | null {
  if (input === undefined || input === null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) return null;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (typeof value !== 'string' || value.length > MAX_INPUT_VALUE) return null;
    out[key] = value;
  }
  return out;
}

const EXPIRED: IgLoginAnswer = {
  success: false,
  expired: true,
  error: tr('Phiên đăng nhập đã kết thúc. Hãy bắt đầu lại.'),
};

export class InstagramLoginManager {
  private readonly sessions = new Map<string, Session>();
  private readonly ttl: number;

  constructor(private readonly deps: IgLoginManagerDeps) {
    this.ttl = deps.idleTtlMs ?? 15 * 60_000;
  }

  get activeCount(): number {
    return this.sessions.size;
  }

  async start(params: { proxyId?: number | null; username?: string; password?: string } = {}): Promise<IgLoginAnswer> {
    let proxyUrl = '';
    const proxyId = params.proxyId;
    if (proxyId) {
      const url = this.deps.proxyUrlFor(proxyId);
      if (!url) return { success: false, error: tr('Proxy đã chọn không tồn tại.') };
      proxyUrl = url;
    }
    let created: IgLoginProcess | undefined;
    try {
      created = this.deps.createProcess();
      await created.start();
      // Set before loginStart so Instagram sees the same network for the whole login.
      if (proxyUrl) await created.request('setProxy', { proxyUrl });
    } catch (err: any) {
      Logger.warn(`[IGLogin] Could not start the login bridge: ${err?.message || err}`);
      // created is unset when createProcess threw (bridge binary missing).
      try { await created?.stop(); } catch { /* ignore */ }
      return { success: false, error: err?.code === 'BRIDGE_MISSING' ? err.message : tr('Không thể khởi tạo đăng nhập Instagram.'), code: err?.code };
    }
    const session: Session = {
      id: crypto.randomUUID(), proc: created, proxyId, proxyUrl, step: null, credentialsPending: true, touchedAt: Date.now(), timer: null,
    };
    this.sessions.set(session.id, session);
    this.touch(session);

    const username = String(params.username || '').trim();
    if (username && params.password) {
      return this.submit({ sessionId: session.id, input: { username, password: String(params.password) } });
    }
    session.step = credentialsStep();
    return { success: true, sessionId: session.id, step: session.step };
  }

  async submit(params: { sessionId?: string; input?: unknown }): Promise<IgLoginAnswer> {
    const session = this.live(params.sessionId);
    if (!session) return EXPIRED;
    const input = cleanInput(params.input);
    if (!input) return { success: false, error: tr('Dữ liệu xác thực không hợp lệ.') };
    this.touch(session);
    if (session.credentialsPending) {
      const username = String(input.username || '').trim();
      const password = input.password || '';
      if (!username || !password) {
        return { success: false, sessionId: session.id, step: session.step ?? undefined, reason: 'credentials_missing', error: tr('Nhập tên người dùng và mật khẩu Instagram.') };
      }
      return this.call(session, 'loginStart', { username, password }, () => { session.credentialsPending = false; });
    }
    return this.call(session, 'loginSubmit', { stepId: session.step?.step_id || '', input });
  }

  /** display_and_wait: wait for the approval on another device; `waiting` while the same step comes back. */
  async wait(params: { sessionId?: string }): Promise<IgLoginAnswer> {
    const session = this.live(params.sessionId);
    if (!session) return EXPIRED;
    if (session.credentialsPending) return { success: true, sessionId: session.id, step: session.step ?? undefined };
    this.touch(session);
    const before = session.step;
    const answer = await this.call(session, 'loginSubmit', { stepId: before?.step_id || '', input: {} });
    if (answer.success && answer.step && before && answer.step.type === 'display_and_wait' && answer.step.step_id === before.step_id) {
      answer.waiting = true;
    }
    return answer;
  }

  /** "Thử cách khác" on a step with can_cancel. */
  async back(params: { sessionId?: string }): Promise<IgLoginAnswer> {
    const session = this.live(params.sessionId);
    if (!session) return EXPIRED;
    this.touch(session);
    return this.call(session, 'loginBack', { stepId: session.step?.step_id || '' });
  }

  /** Runs the current `cookies` step in the verification window, then submits what it yields. */
  async runWebStep(
    params: { sessionId?: string },
    runWindow: (step: IgLoginStep, proxyUrl: string) => Promise<Record<string, string>>,
  ): Promise<IgLoginAnswer> {
    const session = this.live(params.sessionId);
    if (!session) return EXPIRED;
    const step = session.step;
    if (step?.type !== 'cookies' || !step.cookies) {
      return { success: false, error: tr('Bước hiện tại không cần mở cửa sổ xác minh.') };
    }
    this.touch(session);
    let values: Record<string, string>;
    try {
      values = await runWindow(step, session.proxyUrl);
    } catch (err: any) {
      // Window closed or failed: the wizard keeps the step so the user can open it again.
      return { success: false, sessionId: session.id, step, error: err?.message || tr('Không hoàn tất được bước xác minh.') };
    }
    // The wizard may have been cancelled or expired while the window was open.
    const current = this.live(session.id);
    if (!current || current.step?.step_id !== step.step_id) return EXPIRED;
    this.touch(current);
    return this.call(current, 'loginSubmit', { stepId: step.step_id, input: values });
  }

  async cancel(params: { sessionId?: string }): Promise<{ success: boolean }> {
    const session = this.sessions.get(String(params.sessionId || ''));
    if (!session) return { success: true };
    // loginCancel is not ordered: it interrupts a running step, then the process goes away.
    try { await session.proc.request('loginCancel', {}, { timeoutMs: 5_000 }); } catch { /* ignore */ }
    await this.dispose(session.id);
    return { success: true };
  }

  async cancelAll(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((id) => this.dispose(id)));
  }

  // ─── internals ─────────────────────────────────────────────────────────

  private live(sessionId: string | undefined): Session | null {
    const session = this.sessions.get(String(sessionId || ''));
    if (!session) return null;
    if (!session.proc.running) {
      void this.dispose(session.id);
      return null;
    }
    return session;
  }

  private touch(session: Session): void {
    session.touchedAt = Date.now();
    if (session.timer) clearTimeout(session.timer);
    session.timer = setTimeout(() => {
      Logger.log(`[IGLogin] Wizard ${session.id.slice(0, 8)} idle, dropped`);
      void this.dispose(session.id);
    }, this.ttl);
    (session.timer as any).unref?.();
  }

  private async dispose(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.sessions.delete(sessionId);
    if (session.timer) clearTimeout(session.timer);
    try { await session.proc.stop(); } catch { /* ignore */ }
  }

  private async call(session: Session, method: string, params: Record<string, any>, onOk?: () => void): Promise<IgLoginAnswer> {
    let result: IgLoginResult;
    try {
      result = await session.proc.request<IgLoginResult>(method, params, { timeoutMs: IG_LOGIN_RPC_TIMEOUT_MS });
    } catch (err: any) {
      return this.failure(session, err);
    }
    onOk?.();
    if (!this.sessions.has(session.id)) return EXPIRED;
    const step = result?.step;
    if (!step || typeof step.type !== 'string') {
      await this.dispose(session.id);
      return { success: false, ended: true, error: tr('Đăng nhập Instagram thất bại. Hãy thử lại.') };
    }
    if (step.type !== 'complete') {
      session.step = step;
      return { success: true, sessionId: session.id, step };
    }
    await this.dispose(session.id);
    if (!result.account?.igid || !result.state) {
      return { success: false, ended: true, error: tr('Đăng nhập hoàn tất nhưng không nhận được phiên Instagram.') };
    }
    try {
      const saved = await this.deps.onComplete({ account: result.account, state: result.state, proxyId: session.proxyId });
      return { success: true, complete: true, ...saved };
    } catch (err: any) {
      Logger.warn(`[IGLogin] Saving the account failed: ${err?.message || err}`);
      return { success: false, ended: true, error: err?.message || tr('Không lưu được tài khoản Instagram.') };
    }
  }

  private async failure(session: Session, err: any): Promise<IgLoginAnswer> {
    const reason = igErrorReason(err?.message);
    const code = typeof err?.code === 'string' ? err.code : undefined;
    if (reason === 'login_cancelled' || code === 'ABORTED') {
      return { success: false, cancelled: true, sessionId: session.id };
    }
    Logger.warn(`[IGLogin] Step failed: ${code || ''} ${reason || ''}`.trim());
    // Any bridge error ends the bridge-side flow (no_login afterwards).
    await this.dispose(session.id);
    return {
      success: false,
      ended: true,
      error: describeIgError(err, tr('Đăng nhập Instagram thất bại. Hãy thử lại.')),
      ...(reason ? { reason } : {}),
      ...(code ? { code } : {}),
    };
  }
}
