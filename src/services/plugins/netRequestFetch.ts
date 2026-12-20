/**
 * A small fetch for the main process on top of Electron's net.request, for callers that check every redirect hop
 * themselves (PluginStore). Electron's net.fetch cannot do redirect: 'manual': it hands the mode to ClientRequest and
 * never answers its 'redirect' event, so the first redirect rejects with "Redirect was cancelled" instead of returning
 * the 3xx. Here, in 'manual' mode, a redirect comes back as a body-less 3xx response with its Location and the request
 * is dropped; the caller decides whether to request the next hop.
 */
import type { FetchLike, FetchResponseLike } from './PluginStore';

/** The part of Electron's ClientRequest used here. */
export interface ClientRequestLike {
    setHeader(name: string, value: string): void;
    on(event: string, listener: (...args: any[]) => void): unknown;
    abort(): void;
    end(): void;
}
export type NetRequestLike = (options: { method: string; url: string; redirect: 'manual' | 'follow' }) => ClientRequestLike;

function abortError(): Error {
    const err = new Error('This operation was aborted');
    err.name = 'AbortError';
    return err;
}

function headerReader(raw: Record<string, string | string[] | undefined> | undefined): FetchResponseLike['headers'] {
    const map = new Map<string, string>();
    for (const [k, v] of Object.entries(raw || {})) {
        if (v !== undefined) map.set(k.toLowerCase(), Array.isArray(v) ? v.join(', ') : String(v));
    }
    return { get: (name: string) => map.get(name.toLowerCase()) ?? null };
}

async function readText(body: AsyncIterable<Uint8Array>): Promise<string> {
    const parts: Buffer[] = [];
    for await (const c of body) parts.push(Buffer.from(c));
    return Buffer.concat(parts).toString('utf8');
}

export function createNetRequestFetch(netRequest: NetRequestLike): FetchLike {
    return (url, init = {}) => new Promise<FetchResponseLike>((resolve, reject) => {
        const { signal } = init;
        if (signal?.aborted) { reject(abortError()); return; }
        const manual = init.redirect === 'manual';
        let settled = false;
        let response: any = null;
        let req: ClientRequestLike;
        try {
            req = netRequest({ method: 'GET', url, redirect: manual ? 'manual' : 'follow' });
        } catch (err) {
            reject(err);
            return;
        }
        const onAbort = () => {
            const err = abortError();
            // Body first, so a reader in the middle of it gets the AbortError rather than a premature close.
            try { response?.destroy?.(err); } catch { /* already gone */ }
            try { req.abort(); } catch { /* already finished */ }
            if (!settled) { settled = true; reject(err); }
        };
        const unlisten = () => signal?.removeEventListener('abort', onAbort);
        signal?.addEventListener('abort', onAbort, { once: true });

        req.on('redirect', (status: number, _method: string, location: string, headers?: Record<string, string[]>) => {
            // 'follow' goes on by itself; 'manual' stops here and hands the hop to the caller.
            if (!manual || settled) return;
            settled = true;
            unlisten();
            resolve({ status, headers: headerReader({ ...(headers || {}), location }), body: null, text: async () => '' });
            // Aborting inside the handler also keeps Electron from failing the request with "Redirect was cancelled".
            try { req.abort(); } catch { /* ignore */ }
        });
        req.on('response', (res: any) => {
            if (settled) { try { res.destroy?.(); } catch { /* ignore */ } return; }
            settled = true;
            response = res;
            res.once?.('end', unlisten);
            res.once?.('close', unlisten);
            resolve({ status: res.statusCode, headers: headerReader(res.headers), body: res, text: () => readText(res) });
        });
        // Always listened to: an 'error' event without a listener would throw. After the response, errors reach the body.
        req.on('error', (err: Error) => {
            if (settled) return;
            settled = true;
            unlisten();
            reject(err);
        });
        for (const [k, v] of Object.entries(init.headers || {})) req.setHeader(k, v);
        req.end();
    });
}

/** The main-process default: Electron's net, so the system proxy and certificate store still apply. */
export function electronNetFetch(): FetchLike {
    const { net } = require('electron');
    return createNetRequestFetch(options => net.request(options));
}
