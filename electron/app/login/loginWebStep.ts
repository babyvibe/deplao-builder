/**
 * loginWebStep.ts
 * Runs a login `cookies` step (verification window) of a bridge login wizard in a throwaway browser window and returns
 * the values it yields; the caller submits them to its bridge. Used by Messenger (Google reCAPTCHA, `extract_js`) and
 * Instagram (captcha with `extract_js`, web challenge / web login by session cookies once the page reached
 * `wait_for_url_pattern`).
 *
 * The window has no Node access, an in-memory session partition of its own per login (cleared afterwards, never shared
 * with the main window) and uses the account / login proxy, so the platform sees the same network as the rest of the
 * login. The user never sees the collected values.
 */

import { BrowserWindow, session as electronSession, type Session } from 'electron';
import { v4 as uuid } from 'uuid';
import Logger from '../../../src/utils/Logger';
import { tr } from '../../../src/shared/i18n';

const WEB_STEP_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_VALUE_LENGTH = 16 * 1024;
/** Chromium's code for a navigation replaced by another one (redirects). */
const ERR_ABORTED = -3;
const COOKIE_CHECK_DEBOUNCE_MS = 250;

export interface LoginWebCookieField {
  id: string;
  required?: boolean;
  sources?: Array<{ type: string; name: string; cookie_domain?: string; request_url_regex?: string }>;
}

/** The part of a wizard step the window needs (Messenger NativeLoginStep and Instagram IgLoginStep both fit). */
export interface LoginWebStep {
  step_id?: string;
  cookies?: {
    url: string;
    user_agent?: string;
    initial_cookies?: Array<{ name: string; value: string; domain: string; path?: string; secure?: boolean; http_only?: boolean }>;
    fields?: LoginWebCookieField[];
    extract_js?: string;
    wait_for_url_pattern?: string;
    hidden?: boolean;
  };
}

export interface LoginWebStepOptions {
  proxyUrl?: string;
  parent?: BrowserWindow | null;
  /** Window title (already translated). */
  title: string;
  /** Prefix of the in-memory partition; a uuid is appended so every login has its own session. */
  partitionPrefix: string;
  /** Log tag, e.g. "[FBLoginWebStep]". */
  logTag: string;
  /** Error text when the proxy is SOCKS with a password (Chromium cannot authenticate to SOCKS). */
  socksAuthError?: string;
  /**
   * Without `extract_js`: read the cookie fields whenever the page navigates or its cookies change and finish once the
   * required ones exist (and the URL matches `wait_for_url_pattern`). Off = a step without `extract_js` only ends when
   * the window is closed (Messenger behaviour).
   */
  collectCookiesWithoutScript?: boolean;
  width?: number;
  height?: number;
}

export class LoginWebStepClosedError extends Error {
  constructor() {
    super(tr('Cửa sổ xác minh đã đóng trước khi hoàn tất.'));
    this.name = 'NativeLoginWebStepClosedError';
  }
}

type WebStepProxy = { rules: string; username?: string; password?: string };

export function parseWebStepProxy(proxyUrl: string | undefined, socksAuthError?: string): WebStepProxy | null {
  if (!proxyUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(proxyUrl);
  } catch {
    throw new Error(tr('Proxy của phiên đăng nhập không hợp lệ.'));
  }
  const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
  if (!['http', 'https', 'socks4', 'socks5', 'socks5h'].includes(scheme)) {
    throw new Error(tr('Cửa sổ xác minh không hỗ trợ proxy {{scheme}}.', { scheme }));
  }
  const username = parsed.username ? decodeURIComponent(parsed.username) : undefined;
  if (username && scheme.startsWith('socks')) {
    // Chromium cannot authenticate to SOCKS proxies.
    throw new Error(socksAuthError || tr('Cửa sổ xác minh không hỗ trợ proxy SOCKS có mật khẩu. Hãy dùng proxy HTTP.'));
  }
  return {
    rules: `${scheme === 'socks5h' ? 'socks5' : scheme}://${parsed.host}`,
    username,
    password: parsed.password ? decodeURIComponent(parsed.password) : '',
  };
}

function compilePattern(pattern?: string): RegExp | null {
  if (!pattern) return null;
  try {
    return new RegExp(pattern);
  } catch {
    return null;
  }
}

/** Keep only string values of requested fields from what extract_js resolved to. */
function pickValues(value: unknown, fieldIds: Set<string>): Record<string, string> {
  const result: Record<string, string> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (fieldIds.has(key) && typeof item === 'string' && item.length > 0 && item.length <= MAX_VALUE_LENGTH) {
      result[key] = item;
    }
  }
  return result;
}

/** Fill fields that name a cookie source and are still missing. */
async function fillFromCookies(ses: Session, fields: LoginWebCookieField[], values: Record<string, string>): Promise<void> {
  for (const field of fields) {
    if (values[field.id]) continue;
    for (const source of field.sources || []) {
      if (source.type !== 'cookie' || !source.name) continue;
      const cookies = await ses.cookies.get({ name: source.name, ...(source.cookie_domain ? { domain: source.cookie_domain } : {}) });
      const value = cookies.find((cookie) => cookie.value)?.value;
      if (value && value.length <= MAX_VALUE_LENGTH) {
        values[field.id] = value;
        break;
      }
    }
  }
}

export async function runLoginWebStep(step: LoginWebStep, opts: LoginWebStepOptions): Promise<Record<string, string>> {
  const params = step.cookies;
  if (!params?.url) throw new Error(tr('Bước xác minh không có địa chỉ trang.'));
  let target: URL;
  try {
    target = new URL(params.url);
  } catch {
    throw new Error(tr('Địa chỉ trang xác minh không hợp lệ.'));
  }
  if (target.protocol !== 'https:') throw new Error(tr('Trang xác minh phải dùng HTTPS.'));

  const fields = params.fields || [];
  const fieldIds = new Set(fields.map((field) => field.id).filter(Boolean));
  const requiredIds = fields.filter((field) => field.required).map((field) => field.id);
  const waitPattern = compilePattern(params.wait_for_url_pattern);
  const proxy = parseWebStepProxy(opts.proxyUrl, opts.socksAuthError);
  const cookieMode = !!opts.collectCookiesWithoutScript && !params.extract_js;

  // No "persist:" prefix: the partition lives in memory only.
  const partition = `${opts.partitionPrefix}${uuid()}`;
  const ses = electronSession.fromPartition(partition, { cache: false });
  ses.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on('will-download', (event) => event.preventDefault());
  if (proxy) await ses.setProxy({ proxyRules: proxy.rules });
  if (params.user_agent) ses.setUserAgent(params.user_agent);
  for (const cookie of params.initial_cookies || []) {
    const host = String(cookie.domain || '').replace(/^\./, '');
    if (!host) continue;
    await ses.cookies.set({
      url: `https://${host}${cookie.path || '/'}`,
      name: cookie.name,
      value: cookie.value,
      domain: cookie.domain,
      path: cookie.path || '/',
      secure: cookie.secure,
      httpOnly: cookie.http_only,
    }).catch(() => {});
  }

  const parent = opts.parent && !opts.parent.isDestroyed() ? opts.parent : undefined;
  const win = new BrowserWindow({
    width: opts.width ?? 480,
    height: opts.height ?? 720,
    parent,
    show: !params.hidden,
    title: opts.title,
    autoHideMenuBar: true,
    webPreferences: {
      partition,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });

  return await new Promise<Record<string, string>>((resolve, reject) => {
    let settled = false;
    let collected: Record<string, string> | null = null;
    let cookieTimer: ReturnType<typeof setTimeout> | null = null;

    const onCookieChanged = () => scheduleCookieCheck();
    const finish = (outcome: Record<string, string> | Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (cookieTimer) clearTimeout(cookieTimer);
      if (cookieMode) ses.cookies.removeListener('changed', onCookieChanged);
      if (!win.isDestroyed()) win.destroy();
      void ses.clearStorageData().catch(() => {});
      if (outcome instanceof Error) reject(outcome);
      else resolve(outcome);
    };
    const timer = setTimeout(
      () => finish(new Error(tr('Hết thời gian xác minh (5 phút). Vui lòng thử lại.'))),
      WEB_STEP_TIMEOUT_MS,
    );

    const urlReached = () => !waitPattern || waitPattern.test(win.webContents.getURL());

    // wait_for_url_pattern: values are only final once the page reached it.
    const maybeFinish = () => {
      if (!collected || settled || win.isDestroyed()) return;
      if (urlReached()) finish(collected);
    };

    // extract_js resolves when the page hands over the values, e.g. the
    // reCAPTCHA page calling window.FbLoginRecaptcha.onRecaptcha(). A
    // navigation drops the page context, so it is rerun on every load.
    const runExtract = () => {
      if (!params.extract_js || settled || win.isDestroyed()) return;
      win.webContents.executeJavaScript(params.extract_js, true)
        .then(async (value: unknown) => {
          if (settled) return;
          const values = pickValues(value, fieldIds);
          await fillFromCookies(ses, fields, values);
          if (requiredIds.every((id) => values[id])) {
            collected = values;
            maybeFinish();
          }
        })
        .catch((err: any) => {
          if (!settled) Logger.warn(`${opts.logTag} extract_js failed: ${String(err?.message || err).slice(0, 200)}`);
        });
    };

    // Cookie mode (no extract_js): the session cookies appear once the user passed the page.
    const checkCookies = async () => {
      if (settled || win.isDestroyed() || !urlReached()) return;
      const values: Record<string, string> = {};
      await fillFromCookies(ses, fields, values);
      if (settled) return;
      const complete = requiredIds.length > 0
        ? requiredIds.every((id) => values[id])
        : Object.keys(values).length > 0;
      if (complete) {
        collected = values;
        maybeFinish();
      }
    };
    const scheduleCookieCheck = () => {
      if (!cookieMode || settled) return;
      if (cookieTimer) clearTimeout(cookieTimer);
      cookieTimer = setTimeout(() => {
        cookieTimer = null;
        checkCookies().catch((err: any) => {
          if (!settled) Logger.warn(`${opts.logTag} cookie check failed: ${String(err?.message || err).slice(0, 200)}`);
        });
      }, COOKIE_CHECK_DEBOUNCE_MS);
    };
    if (cookieMode) ses.cookies.on('changed', onCookieChanged);

    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, url) => {
      if (!/^https:\/\//i.test(url)) event.preventDefault();
    });
    win.webContents.on('login', (event, _details, authInfo, callback) => {
      if (authInfo.isProxy && proxy?.username) {
        event.preventDefault();
        callback(proxy.username, proxy.password || '');
      }
    });
    win.webContents.on('dom-ready', () => {
      runExtract();
      scheduleCookieCheck();
    });
    win.webContents.on('did-navigate', () => {
      maybeFinish();
      scheduleCookieCheck();
    });
    win.webContents.on('did-navigate-in-page', () => {
      maybeFinish();
      scheduleCookieCheck();
    });
    win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, _url, isMainFrame) => {
      if (isMainFrame && errorCode !== ERR_ABORTED) {
        finish(new Error(tr('Không mở được trang xác minh ({{v1}}).', { v1: errorDescription || errorCode })));
      }
    });
    // Closing after the values arrived still counts (the URL wait is optional).
    win.on('closed', () => finish(collected ?? new LoginWebStepClosedError()));

    win.loadURL(target.toString()).catch(() => {
      // Reported through did-fail-load; an aborted load is a redirect.
    });
  });
}
