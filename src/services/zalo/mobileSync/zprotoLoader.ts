/**
 * Gets Zalo's libzproto (see zprotoModule) from Zalo Web and makes zca-js use it for sync v2:
 *   chat.zalo.me → sync-v2-worker.<hash>.js → libs/libzproto_wasm_bg.<hash>.wasm
 *
 * `api.syncMessages` takes `loadZProto` from zca-js's `sync/zproto` file at every call, so replacing it there is enough; the
 * requests to the phone and the reading of its answers stay zca-js's.
 */
import * as path from 'path';
import Logger from '../../../utils/Logger';
import { instantiateZproto, Zproto, ZprotoError } from './zprotoModule';

const ZALO_WEB_URL = 'https://chat.zalo.me/';
/** The page, the worker script (3 MB) and the module (250 KB) together; past this the backup way is the faster one */
const DOWNLOAD_TIMEOUT_MS = 45_000;
const RETRY_DELAY_MS = 1_000;

let loaded: Zproto | null = null;
let loading: Promise<Zproto> | null = null;
let installed = false;

/** A file of the zca-js build the main process runs (`exports` in its package.json only opens the entry point, not full paths). */
function zcaFile(name: string): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require(path.join(path.dirname(require.resolve('zca-js')), name));
}

async function download(ctx: any): Promise<{ name: string; bytes: Uint8Array }> {
    // zca-js's own request: the account's cookies, user agent and proxy
    const { request } = zcaFile('utils.cjs');
    const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
    const get = async (file: string, headers: Record<string, string>) => {
        const url = new URL(file, ZALO_WEB_URL).href;
        const response = await request(ctx, url, { method: 'GET', headers, signal });
        if (!response.ok) throw new Error(`${url} → HTTP ${response.status}`);
        return response;
    };

    const page: string = await (await get('', { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' })).text();
    const worker = /sync-v2-worker\.[0-9a-f]+\.js/.exec(page)?.[0];
    if (!worker) throw new ZprotoError('chat.zalo.me names no sync worker script');
    const script: string = await (await get(worker, {
        accept: '*/*', 'sec-fetch-dest': 'script', 'sec-fetch-mode': 'no-cors', 'sec-fetch-site': 'same-origin',
    })).text();
    const name = /libs\/libzproto_wasm_bg\.[0-9a-f]+\.wasm/.exec(script)?.[0];
    if (!name) throw new ZprotoError('the sync worker script names no libzproto file');
    return { name, bytes: new Uint8Array(await (await get(name, { accept: '*/*' })).arrayBuffer()) };
}

async function load(ctx: any): Promise<Zproto> {
    const file = await download(ctx).catch(async (err: any) => {
        // Not found = Zalo changed it; taking too long = trying again takes as long. A dropped connection gets a second chance
        if (err instanceof ZprotoError || err?.name === 'TimeoutError' || err?.name === 'AbortError') throw err;
        await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS));
        return download(ctx);
    });
    const { zproto } = await instantiateZproto(file.bytes);
    Logger.log(`[MobileSync] đã nạp ${file.name} (${Math.round(file.bytes.length / 1024)} KB)`);
    return zproto;
}

/**
 * The module, downloaded once for every account and kept until `forgetZproto`.
 * @param ctx the zca-js session context to download with
 * @throws {ZprotoError} it cannot be used right now
 */
export function loadZproto(ctx: any): Promise<Zproto> {
    if (loaded) return Promise.resolve(loaded);
    loading ??= load(ctx)
        .then(zproto => (loaded = zproto))
        .catch((err: any) => { throw err instanceof ZprotoError ? err : new ZprotoError(`not downloaded (${err?.message || err})`); })
        .finally(() => { loading = null; });
    return loading;
}

/** The module failed on real data: the next sync downloads what Zalo serves by then. */
export function forgetZproto(): void {
    loaded = null;
}

/** Puts `loadZproto` in place of zca-js's own loader. False = this zca-js is laid out differently: it goes on with its own. */
function install(): boolean {
    if (installed) return true;
    try {
        const own = zcaFile('sync/zproto.cjs');
        if (typeof own.loadZProto !== 'function') throw new Error('loadZProto not found');
        own.loadZProto = loadZproto;
        installed = true;
    } catch (err: any) {
        Logger.warn(`[MobileSync] không thay được phần nạp libzproto của zca-js: ${err?.message || err}`);
    }
    return installed;
}

/**
 * Has the module ready before `api.syncMessages` asks the phone for anything.
 * @throws {ZprotoError} it cannot be used right now: nothing was sent to the phone yet
 */
export async function prepareZproto(api: any): Promise<void> {
    if (install()) await loadZproto(api.getContext());
}
