/**
 * plugin-worker: runs the backend of ONE plugin in its own process.
 *
 * Electron: utilityProcess.fork (process.parentPort). Tests: child_process.fork (process.send).
 * This file stands alone: it only uses Node's built-in modules (unpacked from asar when packaged).
 *
 * Protocol (every message is an object with t):
 *   host → worker  { t:'req', id, method, params }   activate | deactivate | node.execute | route.handle
 *                                                   | schedule.run | composer.command | ping
 *                                                   | ai.complete | ai.transcribe | ai.status | ai.models
 *   worker → host  { t:'res', id, result } | { t:'res', id, error:{ code, message, status, retryAfterMs } }
 *   worker → host  { t:'call', id, method, params }  deplao.* (API, storage, log, events...)
 *   host → worker  { t:'ret', id, result } | { t:'ret', id, error }
 *   host → worker  { t:'note', method, params }     event | settings.changed
 *   worker → host  { t:'log', level, message }      console.* and deplao.log.*
 */
/* eslint-disable @typescript-eslint/no-var-requires */
import * as path from 'path';
import { pathToFileURL } from 'url';

type Msg = { t: string; id?: number; method?: string; params?: any; result?: any; error?: any; level?: string; message?: string };

const parentPort: any = (process as any).parentPort;
const send = (msg: Msg): void => {
    try {
        if (parentPort) parentPort.postMessage(msg);
        else if (process.send) process.send(msg);
    } catch { /* host already closed */ }
};

const PLUGIN_ID = process.env.DEPLAO_PLUGIN_ID || '';
const PLUGIN_DIR = process.env.DEPLAO_PLUGIN_DIR || '';
const DATA_DIR = process.env.DEPLAO_PLUGIN_DATA_DIR || '';
const ENTRY = process.env.DEPLAO_PLUGIN_ENTRY || '';
const IS_DEV = process.env.DEPLAO_PLUGIN_DEV === '1';

// ── Log: console.* → host ───────────────────────────────────────────────
function fmt(args: any[]): string {
    return args.map(a => {
        if (a instanceof Error) return a.stack || a.message;
        if (typeof a === 'string') return a;
        try { return JSON.stringify(a); } catch { return String(a); }
    }).join(' ').slice(0, 4000);
}
const log = (level: string, ...args: any[]) => send({ t: 'log', level, message: fmt(args) });
console.log = (...a: any[]) => log('info', ...a);
console.info = (...a: any[]) => log('info', ...a);
console.warn = (...a: any[]) => log('warn', ...a);
console.error = (...a: any[]) => log('error', ...a);
console.debug = (...a: any[]) => { if (IS_DEV) log('debug', ...a); };

// A plugin must not exit the process by itself or load Electron.
(process as any).exit = (code?: number) => { log('warn', `process.exit(${code ?? ''}) bị chặn trong plugin`); };
const Module: any = require('module');
const originalLoad = Module._load;
Module._load = function (request: string, ...rest: any[]) {
    if (request === 'electron' || request === 'original-fs') throw new Error(`Plugin không được dùng module "${request}"`);
    return originalLoad.call(this, request, ...rest);
};

process.on('uncaughtException', err => log('error', 'uncaughtException:', err));
process.on('unhandledRejection', err => log('error', 'unhandledRejection:', err));

// ── Calls to host ────────────────────────────────────────────────────────────
let nextCallId = 1;
const calls = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();

function hostCall(method: string, params?: any): Promise<any> {
    const id = nextCallId++;
    send({ t: 'call', id, method, params: params ?? {} });
    return new Promise((resolve, reject) => calls.set(id, { resolve, reject }));
}

function toError(e: any): Error {
    const err: any = new Error(e?.message || 'Lỗi không rõ');
    err.code = e?.code;
    err.status = e?.status;
    err.details = e?.details;
    return err;
}

// ── SDK deplao.* cho backend ────────────────────────────────────────────────
const eventHandlers = new Map<string, Set<(ev: any) => void>>();
const settingsHandlers = new Set<(s: any) => void>();
let currentSettings: Record<string, any> = {};

function typeMatches(pattern: string, type: string): boolean {
    if (pattern === '*') return true;
    if (pattern.endsWith('.*')) return type.startsWith(pattern.slice(0, -1));
    return pattern === type;
}

function resubscribe(): Promise<any> {
    const types = Array.from(eventHandlers.keys());
    if (!types.length) return hostCall('events.unsubscribe');
    return hostCall('events.subscribe', { types });
}

/** API function returns data; paged lists also get a .pagination property. */
async function api(method: string, params?: any): Promise<any> {
    const res = await hostCall(method, params);
    const data = res?.data;
    if (res && res.pagination && data && typeof data === 'object') {
        try { Object.defineProperty(data, 'pagination', { value: res.pagination, enumerable: false }); } catch { /* ignore */ }
    }
    return data;
}

/** A group with its own functions (media.upload) can still call an operationId: deplao.media.downloadLibraryItem({ uuid }). */
function apiGroup<T extends Record<string, any>>(own: T): T {
    return new Proxy(own, {
        get(target, fn) {
            if (typeof fn !== 'string') return undefined;
            if (fn in target) return (target as any)[fn];
            if (fn === 'then') return undefined;
            return (params?: any) => api(fn, params);
        },
    });
}

const SPECIAL: Record<string, any> = {
    call: (operationId: string, params?: any) => api(operationId, params),
    api: {
        call: (operationId: string, params?: any) => api(operationId, params),
        request: (method: string, p: string, opts: { query?: any; body?: any } = {}) => api('api.request', { method, path: p, ...opts }),
    },
    storage: {
        get: (key: string) => hostCall('storage.get', { key }),
        set: (key: string, value: any) => hostCall('storage.set', { key, value }),
        delete: (key: string) => hostCall('storage.delete', { key }),
        list: (prefix = '', limit = 100) => hostCall('storage.list', { prefix, limit }),
        dataDir: () => DATA_DIR,
    },
    // Encrypted secrets (permission storage): the host stores them under a reserved prefix that storage.get / list never expose.
    secrets: {
        get: (key: string) => hostCall('secrets.get', { key }),
        set: (key: string, value: string) => hostCall('secrets.set', { key, value }),
        delete: (key: string) => hostCall('secrets.delete', { key }),
    },
    settings: {
        get: () => Promise.resolve({ ...currentSettings }),
        onChange: (cb: (s: any) => void) => { settingsHandlers.add(cb); return () => settingsHandlers.delete(cb); },
    },
    log: {
        debug: (...a: any[]) => hostCall('log.debug', { message: fmt(a) }),
        info: (...a: any[]) => hostCall('log.info', { message: fmt(a) }),
        warn: (...a: any[]) => hostCall('log.warn', { message: fmt(a) }),
        error: (...a: any[]) => hostCall('log.error', { message: fmt(a) }),
    },
    events: {
        on: (type: string, handler: (ev: any) => void) => {
            const set = eventHandlers.get(type) || new Set();
            set.add(handler);
            eventHandlers.set(type, set);
            void resubscribe().catch(err => log('error', 'events.on:', err?.message || err));
            return () => {
                set.delete(handler);
                if (!set.size) eventHandlers.delete(type);
                void resubscribe().catch(() => undefined);
            };
        },
        emit: (name: string, data?: any) => hostCall('events.emit', { name, data }),
    },
    workflow: {
        trigger: (type: string, payload?: any) => hostCall('workflow.trigger', { type, payload }),
    },
    http: {
        fetch: (url: string, init: any = {}) => hostCall('http.fetch', { url, init }),
    },
    media: apiGroup({
        upload: (name: string, data: Buffer | string, mime = '') => hostCall('media.upload', {
            name, mime, dataBase64: Buffer.isBuffer(data) ? data.toString('base64') : Buffer.from(String(data)).toString('base64'),
        }),
        // JPEG stills of a video in the plugin data folder or Deplao's media folder; the host validates the path and the numbers.
        extractFrames: (input: { path: string; everySec?: number; max?: number }) => hostCall('media.extractFrames', input ?? {}),
    }),
    // Like media, the group keeps working as an operationId namespace: deplao.ui.<operationId>(params).
    ui: apiGroup({
        notify: (input: { title: string; body?: string; level?: 'info' | 'warning' | 'error' }) => hostCall('ui.notify', input ?? {}),
    }),
    system: {
        info: () => hostCall('system.info'),
    },
    // Cloudflare Worker + D1 already connected in Deplao (cloudflare:workers permission). The host checks the permission + name prefix;
    // bundleDir / dir is a relative folder inside the plugin: main reads the files itself, the contents are not sent over RPC.
    // Attaching a domain: Deplao asks the user with its own dialog before writing DNS.
    cloudflare: {
        status: () => hostCall('cloudflare.status'),
        zones: () => hostCall('cloudflare.zones'),
        d1: {
            ensure: (name: string) => hostCall('cloudflare.d1.ensure', { name }),
            migrate: (name: string, dir: string) => hostCall('cloudflare.d1.migrate', { name, dir }),
            query: (name: string, sql: string, params?: Array<string | number | null>) => hostCall('cloudflare.d1.query', { name, sql, params: params ?? [] }),
        },
        workers: {
            get: (name: string) => hostCall('cloudflare.workers.get', { name }),
            deployBundle: (input: any) => hostCall('cloudflare.workers.deployBundle', input ?? {}),
            domains: {
                list: (name: string) => hostCall('cloudflare.workers.domains.list', { name }),
                attach: (name: string, hostname: string) => hostCall('cloudflare.workers.domains.attach', { name, hostname }),
                detach: (name: string, hostname: string) => hostCall('cloudflare.workers.domains.detach', { name, hostname }),
            },
        },
    },
};

/** deplao.<group>.<operationId>(params): the group is only for readability, the function name is the API v1 operationId. */
const deplao: any = new Proxy(SPECIAL, {
    get(target, ns: string) {
        if (typeof ns !== 'string') return undefined;
        if (ns in target) return target[ns];
        return new Proxy({}, {
            get(_t, fn: string) {
                if (typeof fn !== 'string' || fn === 'then') return undefined;
                return (params?: any) => api(fn, params);
            },
        });
    },
});

// ── Plugin backend ───────────────────────────────────────────────────────
let backend: any = null;

async function loadBackend(): Promise<any> {
    if (backend) return backend;
    const entry = path.resolve(PLUGIN_DIR, ENTRY);
    if (!entry.startsWith(path.resolve(PLUGIN_DIR) + path.sep)) throw new Error('backend.entry nằm ngoài thư mục plugin');
    let mod: any;
    if (entry.endsWith('.mjs')) mod = await import(pathToFileURL(entry).href);
    else mod = require(entry);
    backend = mod && mod.default && typeof mod.default === 'object' ? mod.default : mod;
    return backend;
}

function ctxFor(extra: Record<string, any> = {}) {
    return { deplao, pluginId: PLUGIN_ID, dataDir: DATA_DIR, dev: IS_DEV, settings: { ...currentSettings }, ...extra };
}

// ── AI providers (contributes.aiProviders) ─────────────────────────────────
// Errors keep the code the plugin threw (AI_LIMIT, AI_AUTH...); the host maps any other code to AI_UNAVAILABLE.

async function aiProvider(id: any, method: 'complete' | 'transcribe' = 'complete'): Promise<any> {
    const b = await loadBackend();
    const p = b?.aiProviders?.[id];
    if (!p || typeof p !== 'object' || typeof p[method] !== 'function') {
        const code = method === 'complete' ? 'AI_UNAVAILABLE' : 'AI_UNSUPPORTED';
        throw Object.assign(new Error(`Backend không có aiProviders["${id}"].${method}`), { code });
    }
    return p;
}

/** Only the documented fields go back to the host, so a provider cannot ship large or odd objects over RPC. */
function aiResult(out: any, method: 'complete' | 'transcribe' = 'complete'): { text: string; model?: string; usage?: { input?: number; output?: number } } {
    if (!out || typeof out !== 'object' || typeof out.text !== 'string') {
        throw Object.assign(new Error(`aiProviders.${method} phải trả về { text: string }`), { code: 'AI_UNAVAILABLE' });
    }
    const count = (v: any) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined);
    const usage = out.usage && typeof out.usage === 'object' ? { input: count(out.usage.input), output: count(out.usage.output) } : undefined;
    return { text: out.text, model: typeof out.model === 'string' && out.model ? out.model : undefined, usage };
}

async function handle(method: string, params: any): Promise<any> {
    switch (method) {
        case 'ping':
            return { rss: process.memoryUsage().rss, uptime: process.uptime() };
        case 'activate': {
            currentSettings = params?.settings || {};
            const b = await loadBackend();
            if (typeof b?.activate === 'function') await b.activate(ctxFor());
            if (params?.prevVersion && typeof b?.onUpgrade === 'function') await b.onUpgrade(params.prevVersion, ctxFor());
            return {
                ok: true, nodes: Object.keys(b?.nodes || {}), routes: Object.keys(b?.routes || {}), handlers: Object.keys(b?.handlers || {}),
                aiProviders: Object.keys(b?.aiProviders || {}),
            };
        }
        case 'deactivate': {
            if (backend && typeof backend.deactivate === 'function') await backend.deactivate(ctxFor());
            return { ok: true };
        }
        case 'node.execute': {
            const b = await loadBackend();
            const fn = b?.nodes?.[params?.type];
            if (typeof fn !== 'function') throw Object.assign(new Error(`Backend không có nodes["${params?.type}"]`), { code: 'PLUGIN_NODE_MISSING' });
            return (await fn(params?.cfg || {}, params?.run || {}, ctxFor())) ?? {};
        }
        case 'route.handle': {
            const b = await loadBackend();
            const key = `${params?.method} ${params?.path}`;
            const fn = b?.routes?.[key];
            if (typeof fn !== 'function') return { status: 404, body: { error: `Backend không có routes["${key}"]` } };
            const out = await fn(params?.req || {}, ctxFor());
            if (out && typeof out === 'object' && 'status' in out) return out;
            return { status: 200, body: out ?? null };
        }
        case 'schedule.run': {
            const b = await loadBackend();
            const fn = b?.handlers?.[params?.handler];
            if (typeof fn !== 'function') throw new Error(`Backend không có handlers["${params?.handler}"]`);
            await fn(ctxFor({ scheduleId: params?.id }));
            return { ok: true };
        }
        case 'composer.command': {
            const b = await loadBackend();
            const fn = b?.commands?.[params?.id];
            if (typeof fn !== 'function') throw new Error(`Backend không có commands["${params?.id}"]`);
            return (await fn(params?.context || {}, ctxFor())) ?? null;
        }
        case 'ai.complete': {
            const p = await aiProvider(params?.providerId);
            return aiResult(await p.complete(params?.req || {}, ctxFor({ providerId: params?.providerId })), 'complete');
        }
        case 'ai.transcribe': {
            const p = await aiProvider(params?.providerId, 'transcribe');
            return aiResult(await p.transcribe(params?.req || {}, ctxFor({ providerId: params?.providerId })), 'transcribe');
        }
        case 'ai.status': {
            // status() and models() are optional: a provider without sign-in is ready, and an empty list means "provider default".
            const p = await aiProvider(params?.providerId);
            if (typeof p.status !== 'function') return { ready: true };
            return (await p.status(ctxFor({ providerId: params?.providerId }))) ?? { ready: false };
        }
        case 'ai.models': {
            const p = await aiProvider(params?.providerId);
            if (typeof p.models !== 'function') return [];
            return (await p.models(ctxFor({ providerId: params?.providerId }))) ?? [];
        }
        default:
            throw new Error(`Phương thức không hỗ trợ: ${method}`);
    }
}

function onNote(method: string, params: any): void {
    if (method === 'event') {
        for (const [pattern, set] of eventHandlers) {
            if (!typeMatches(pattern, String(params?.type || ''))) continue;
            for (const h of set) {
                try { Promise.resolve(h(params)).catch(err => log('error', 'event handler:', err)); } catch (err) { log('error', 'event handler:', err); }
            }
        }
    } else if (method === 'settings.changed') {
        currentSettings = params || {};
        for (const h of settingsHandlers) {
            try { h({ ...currentSettings }); } catch (err) { log('error', 'settings.onChange:', err); }
        }
        if (backend && typeof backend.onSettingsChanged === 'function') {
            Promise.resolve(backend.onSettingsChanged({ ...currentSettings }, ctxFor())).catch((err: any) => log('error', 'onSettingsChanged:', err));
        }
    }
}

function onMessage(raw: any): void {
    const msg: Msg = raw && typeof raw === 'object' && 'data' in raw && parentPort ? raw.data : raw;
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'req' && typeof msg.id === 'number') {
        const id = msg.id;
        handle(String(msg.method), msg.params)
            .then(result => send({ t: 'res', id, result }))
            .catch((err: any) => send({
                t: 'res', id,
                error: {
                    code: err?.code || 'PLUGIN_ERROR', message: err?.message || String(err), status: err?.status,
                    // AI providers may say when a plan limit resets (AI_LIMIT); the host passes it on to PluginAiError.
                    retryAfterMs: Number.isFinite(err?.retryAfterMs) ? err.retryAfterMs : undefined,
                },
            }));
    } else if (msg.t === 'ret' && typeof msg.id === 'number') {
        const call = calls.get(msg.id);
        if (!call) return;
        calls.delete(msg.id);
        if (msg.error) call.reject(toError(msg.error));
        else call.resolve(msg.result);
    } else if (msg.t === 'note') {
        onNote(String(msg.method), msg.params);
    }
}

if (parentPort) parentPort.on('message', onMessage);
else process.on('message', onMessage);

send({ t: 'ready' });
