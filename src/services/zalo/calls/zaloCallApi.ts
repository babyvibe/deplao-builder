/**
 * Zalo's voicecall REST API through zca-js, without forking it: registered with the official extension point `api.custom(...)`.
 *
 * Request (what Zalo's own web client sends, zcall-web `page-hook.js` voicecall()):
 *   GET ${voice_call domain}${path}?zpw_ver=…&zpw_type=…&params=${encodeAES(JSON.stringify(params))}   (cookies of the session)
 * `imei` is added to the params for every path except answer / conf / requestsharescreen (callProtocol.zaloCallPathTakesImei).
 *
 * Response: zca-js `resolve` checks both error codes and returns the inner `data`, which is usually AES text once more
 * (decoded here with the session's secret key) or already an object.
 */
import * as crypto from 'crypto';
import { zaloCallPathTakesImei } from './callProtocol';

/** Host of Zalo web's voicecall API when the login's service map has none (`zpw_service_map_v3.voice_call`). */
export const ZALO_VOICE_CALL_FALLBACK_DOMAIN = 'https://voicecall-wpa.chat.zalo.me';
const CUSTOM_NAME = 'deplaoVoiceCall';
const PATH_RE = /^\/api\/voicecall\/[a-z0-9/]+$/;

export interface ZaloCallApiResult<T = any> {
    ok: boolean;
    data: T | null;
    errorCode?: number | null;
    errorMessage?: string;
    /** Host the request went to (no secret: a public Zalo host). */
    domain?: string;
}

/** zca-js decodeAES: AES-CBC, zero IV, PKCS7, key = base64 secret key, text = base64 (maybe URI-encoded). */
export function decodeZaloAes(secretKey: string, data: string): string | null {
    try {
        const key = Buffer.from(secretKey, 'base64');
        if (![16, 24, 32].includes(key.length)) return null;
        let text = data;
        try { text = decodeURIComponent(data); } catch { /* not URI-encoded */ }
        const decipher = crypto.createDecipheriv(`aes-${key.length * 8}-cbc`, key, Buffer.alloc(16));
        return Buffer.concat([decipher.update(Buffer.from(text, 'base64')), decipher.final()]).toString('utf8');
    } catch {
        return null;
    }
}

/** The inner `data` of a voicecall answer: an object as is, JSON text parsed, AES text decoded then parsed. */
export function unwrapVoiceCallData(data: unknown, secretKey: string | null | undefined): any {
    if (typeof data !== 'string') return data ?? null;
    const text = data.trim();
    if (!text) return null;
    if (text[0] === '{' || text[0] === '[') {
        try { return JSON.parse(text); } catch { /* fall through to AES */ }
    }
    const plain = secretKey ? decodeZaloAes(secretKey, text) : null;
    if (plain === null) return text;
    try { return JSON.parse(plain); } catch { return plain; }
}

/** The voicecall host of this session. */
export function voiceCallDomainOf(ctx: any): string {
    const fromMap = ctx?.zpwServiceMap?.voice_call?.[0] ?? ctx?.loginInfo?.zpw_service_map_v3?.voice_call?.[0];
    const domain = typeof fromMap === 'string' && /^https:\/\//.test(fromMap) ? fromMap : ZALO_VOICE_CALL_FALLBACK_DOMAIN;
    return domain.replace(/\/+$/, '');
}

/** Register the custom API on one zca-js instance (each reconnect creates a new one). Safe to call twice. */
export function installZaloCallApi(api: any): void {
    if (!api || typeof api.custom !== 'function' || typeof api[CUSTOM_NAME] === 'function') return;
    api.custom(CUSTOM_NAME, async ({ ctx, utils, props }: any): Promise<ZaloCallApiResult> => {
        const path = String(props?.path || '');
        if (!PATH_RE.test(path)) return { ok: false, data: null, errorMessage: 'invalid voicecall path' };
        const params = { ...(props?.params || {}) };
        if (zaloCallPathTakesImei(path) && ctx?.imei) params.imei = ctx.imei;
        const domain = voiceCallDomainOf(ctx);
        const encrypted = utils.encodeAES(JSON.stringify(params));
        if (!encrypted) return { ok: false, data: null, errorMessage: 'encodeAES failed', domain };
        const url = utils.makeURL(`${domain}${path}`, { params: encrypted });
        try {
            const response = await utils.request(url, { method: 'GET' });
            const data = await utils.resolve(response);
            return { ok: true, data: unwrapVoiceCallData(data, ctx?.secretKey), domain };
        } catch (err: any) {
            return {
                ok: false,
                data: null,
                errorCode: typeof err?.code === 'number' ? err.code : null,
                errorMessage: String(err?.message || err),
                domain,
            };
        }
    });
}

/** Call one voicecall API path on a zca-js instance (installs the custom API when needed). */
export async function zaloVoiceCall<T = any>(api: any, path: string, params: Record<string, unknown>): Promise<ZaloCallApiResult<T>> {
    installZaloCallApi(api);
    if (typeof api?.[CUSTOM_NAME] !== 'function') return { ok: false, data: null, errorMessage: 'zca-js custom API unavailable' };
    return api[CUSTOM_NAME]({ path, params });
}

/**
 * How long one voicecall request may take. zca-js gives its request no timeout: a request that hangs (network, proxy)
 * kept the call in `calling` for ever, and every later call `busy` until the app restarted.
 */
export const CALL_API_TIMEOUT_MS = 15_000;

/**
 * Stops waiting for `work` after `ms` and resolves with `late()` instead. The work itself cannot be cancelled: its answer,
 * if it ever comes, is dropped. A rejection of `work` before then passes through.
 */
export function settleWithin<T>(work: Promise<T>, ms: number, late: () => T): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(late()), ms);
    });
    return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/**
 * zaloVoiceCall that gives up after `timeoutMs`. A timeout carries no error code, so the call screen says Zalo did not
 * answer (check the network), never that Zalo refused the call.
 */
export function zaloVoiceCallWithTimeout<T = any>(
    api: any,
    path: string,
    params: Record<string, unknown>,
    timeoutMs = CALL_API_TIMEOUT_MS,
): Promise<ZaloCallApiResult<T>> {
    return settleWithin(zaloVoiceCall<T>(api, path, params), timeoutMs, () => ({ ok: false, data: null, errorMessage: `timeout ${timeoutMs} ms` }));
}
