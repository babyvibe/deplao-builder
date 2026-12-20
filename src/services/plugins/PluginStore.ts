/**
 * PluginStore: app store (catalog + GitHub releases). It only finds and downloads a .zip, then hands it to
 * PluginManager.inspectZip; the permission review and the install itself stay in the existing flow.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import Logger from '../../utils/Logger';
import { ApiError } from '../api/types';
import { tr, appLocale } from '../../shared/i18n';
import {
    BUNDLED_CATALOG, DEFAULT_CATALOG_URL, PluginCatalogEntry, mergeCatalog, parseGithubRepo, validateCatalog,
} from '../../shared/plugins/pluginCatalog';
import { electronNetFetch } from './netRequestFetch';
import { compareSemver, isValidSemver } from './semver';
import { DEFAULT_ZIP_LIMITS } from './zip';
import type { InstallPreview, PluginManager } from './PluginManager';

const CATALOG_TTL_MS = 15 * 60 * 1000;
const RELEASE_TTL_MS = 15 * 60 * 1000;
const CATALOG_MAX_BYTES = 512 * 1024;
const ICON_MAX_BYTES = 256 * 1024;
const NOTES_MAX = 4000;
const JSON_TIMEOUT_MS = 10_000;
const IDLE_TIMEOUT_MS = 30_000;
const TOTAL_TIMEOUT_MS = 3 * 60 * 1000;
const MAX_HOPS = 5;
const PROGRESS_THROTTLE_MS = 200;
const ALLOWED_HOSTS = ['api.github.com', 'github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com', 'raw.githubusercontent.com'];
const ICON_MIME = ['image/svg+xml', 'image/png', 'image/jpeg', 'image/webp'];

export interface FetchResponseLike {
    status: number;
    headers: { get(name: string): string | null };
    body?: any;
    text(): Promise<string>;
}
export type FetchLike = (url: string, init?: { headers?: Record<string, string>; redirect?: 'manual' | 'follow'; signal?: AbortSignal }) => Promise<FetchResponseLike>;
type ManagerLike = Pick<PluginManager, 'get' | 'inspectZip' | 'cancelInstall' | 'tmpRoot'>;

export interface StoreDeps {
    fetch: FetchLike;
    appVersion: () => string;
    manager: () => ManagerLike;
    now: () => number;
}

export interface StoreLatest {
    version: string; tag: string; publishedAt: string; notes: string; assetName: string; assetSize: number; digest?: string;
}
export type StoreState = 'install' | 'update' | 'installed' | 'dev' | 'unavailable';
export interface StoreApp extends PluginCatalogEntry {
    latest: StoreLatest | null;
    installed: { version: string; source: string } | null;
    state: StoreState;
    reason?: string;
    iconData: string | null;
}
export interface StoreList { apps: StoreApp[]; catalogError?: string; rateLimitedUntil?: number }
export interface StoreProgress { id: string; received: number; total: number }
export interface StoreOrigin { kind: 'github'; repo: string; tag: string; version: string; url: string; catalog: boolean }

interface Release extends StoreLatest { url: string; downloadUrl: string }
interface ReleaseCache { etag?: string; at: number; release: Release | null }

class RateLimited extends Error {
    constructor(public until: number) { super('rate limited'); }
}

function defaultFetch(): FetchLike {
    // Not net.fetch: it rejects every redirect in 'manual' mode, and request() needs each hop to check its host.
    return electronNetFetch();
}
function defaultVersion(): string {
    try { return require('electron').app.getVersion(); } catch { return '0.0.0'; }
}

function sizeText(n: number): string {
    return `${(n / 1048576).toFixed(1)} MB`;
}
function allowedUrl(raw: string): URL | null {
    try {
        const u = new URL(raw);
        return u.protocol === 'https:' && ALLOWED_HOSTS.includes(u.hostname) ? u : null;
    } catch { return null; }
}
function githubError(reason: string): ApiError {
    return new ApiError(502, 'UPSTREAM_ERROR', tr('Không tải được từ GitHub: {{reason}}', { reason }));
}
function rateLimitError(until: number): ApiError {
    return new ApiError(429, 'RATE_LIMITED', tr('GitHub đang giới hạn lượt hỏi, thử lại lúc {{time}}', { time: new Date(until).toLocaleTimeString(appLocale()) }));
}
function errReason(err: any): string {
    if (err?.name === 'AbortError') return tr('hết thời gian chờ');
    return String(err?.message || err).slice(0, 160);
}

/** Streams a response body to a callback; works with web streams and async iterables. */
async function* chunks(body: any): AsyncGenerator<Uint8Array> {
    if (!body) return;
    if (typeof body.getReader === 'function') {
        const reader = body.getReader();
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) return;
                if (value) yield value;
            }
        } finally { try { reader.releaseLock?.(); } catch { /* ignore */ } }
    } else {
        for await (const c of body) yield c as Uint8Array;
    }
}

export class PluginStore {
    private static instance: PluginStore | null = null;
    static getInstance(): PluginStore {
        if (!PluginStore.instance) PluginStore.instance = new PluginStore();
        return PluginStore.instance;
    }
    static setInstanceForTests(i: PluginStore | null): void { PluginStore.instance = i; }

    private deps: StoreDeps;
    private catalogCache: { at: number; entries: PluginCatalogEntry[]; error?: string } | null = null;
    private releases = new Map<string, ReleaseCache>();
    private icons = new Map<string, string | null>();
    private rateLimitedUntil = 0;

    constructor(deps: Partial<StoreDeps> = {}) {
        this.deps = {
            fetch: deps.fetch || (((u, i) => defaultFetch()(u, i)) as FetchLike),
            appVersion: deps.appVersion || defaultVersion,
            manager: deps.manager || (() => require('./PluginManager').PluginManager.getInstance()),
            now: deps.now || Date.now,
        };
    }

    private userAgent(): string { return `Deplao/${this.deps.appVersion()}`; }

    // ─── Catalog ─────────────────────────────────────────────────────────

    private catalogUrl(): string { return process.env.DEPLAO_PLUGIN_CATALOG_URL || DEFAULT_CATALOG_URL; }

    private async catalog(refresh: boolean): Promise<{ entries: PluginCatalogEntry[]; error?: string }> {
        const c = this.catalogCache;
        if (c && !refresh && this.deps.now() - c.at < CATALOG_TTL_MS) return c;
        let next: { at: number; entries: PluginCatalogEntry[]; error?: string };
        try {
            const res = await this.timedFetch(this.catalogUrl(), { 'User-Agent': this.userAgent(), Accept: 'application/json' }, JSON_TIMEOUT_MS);
            if (res.status === 404) {
                // The catalog repo may not exist yet: not an error, just use the bundled list.
                Logger.info('[PluginStore] remote catalog not found (404), using the bundled list');
                next = { at: this.deps.now(), entries: [...BUNDLED_CATALOG] };
                this.catalogCache = next;
                return next;
            }
            if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
            const buf = await this.readCapped(res, CATALOG_MAX_BYTES);
            const entries = validateCatalog(JSON.parse(buf.toString('utf8')));
            next = { at: this.deps.now(), entries: mergeCatalog(entries) };
        } catch (err: any) {
            // The raw reason goes to the log only; the UI gets a short sentence.
            Logger.warn(`[PluginStore] cannot load the remote catalog: ${errReason(err)}`);
            next = { at: this.deps.now(), entries: [...BUNDLED_CATALOG], error: tr('Không tải được danh sách mới nhất từ GitHub, đang hiện danh sách có sẵn.') };
        }
        this.catalogCache = next;
        return next;
    }

    // ─── HTTP helpers ────────────────────────────────────────────────────

    /** One request with every redirect hop checked (https + allowed host). Caller owns the signal. */
    private async request(url: string, headers: Record<string, string>, signal: AbortSignal): Promise<FetchResponseLike> {
        let cur = url;
        for (let hop = 0; hop <= MAX_HOPS; hop++) {
            if (!allowedUrl(cur)) throw githubError(tr('địa chỉ không được phép'));
            const res = await this.deps.fetch(cur, { headers, redirect: 'manual', signal });
            if (res.status >= 300 && res.status < 400 && res.status !== 304) {
                const loc = res.headers.get('location');
                if (!loc) throw githubError(tr('chuyển hướng không hợp lệ'));
                cur = new URL(loc, cur).toString();
                continue;
            }
            return res;
        }
        throw githubError(tr('quá nhiều chuyển hướng'));
    }

    private async timedFetch(url: string, headers: Record<string, string>, ms: number): Promise<FetchResponseLike> {
        const ac = new AbortController();
        const t = setTimeout(() => ac.abort(), ms);
        try { return await this.request(url, headers, ac.signal); } finally { clearTimeout(t); }
    }

    private async readCapped(res: FetchResponseLike, max: number): Promise<Buffer> {
        const len = Number(res.headers.get('content-length'));
        if (Number.isFinite(len) && len > max) throw new Error('too large');
        const parts: Buffer[] = [];
        let n = 0;
        for await (const c of chunks(res.body)) {
            n += c.byteLength;
            if (n > max) throw new Error('too large');
            parts.push(Buffer.from(c));
        }
        return Buffer.concat(parts);
    }

    // ─── Releases ────────────────────────────────────────────────────────

    private parseRelease(repo: string, j: any): Release {
        const tag = String(j?.tag_name || '');
        const assets: any[] = Array.isArray(j?.assets) ? j.assets : [];
        const zips = assets.filter(a => a && typeof a.name === 'string' && /\.zip$/i.test(a.name) && typeof a.browser_download_url === 'string' && a.state !== 'open');
        const name = repo.split('/')[1].toLowerCase();
        const asset = zips.find(a => a.name.toLowerCase().startsWith(name)) || zips[0];
        if (!asset) throw new ApiError(404, 'NOT_FOUND', tr('Bản phát hành {{tag}} không có gói .zip', { tag }));
        const digest = typeof asset.digest === 'string' && /^sha256:[0-9a-f]{64}$/i.test(asset.digest) ? asset.digest.toLowerCase() : undefined;
        return {
            version: tag.replace(/^v/i, ''),
            tag,
            publishedAt: String(j?.published_at || ''),
            notes: String(j?.body || '').slice(0, NOTES_MAX),
            assetName: asset.name,
            assetSize: Number(asset.size) || 0,
            digest,
            url: String(j?.html_url || `https://github.com/${repo}/releases/tag/${tag}`),
            downloadUrl: asset.browser_download_url,
        };
    }

    /** Latest release of a repo (cached 15 min, ETag). null = repo has no release. Throws ApiError / RateLimited. */
    private async latestRelease(repo: string, force: boolean): Promise<Release | null> {
        const cached = this.releases.get(repo);
        const now = this.deps.now();
        if (cached && !force && now - cached.at < RELEASE_TTL_MS) return this.unwrap(repo, cached);
        const headers: Record<string, string> = {
            Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': this.userAgent(),
        };
        if (cached?.etag) headers['If-None-Match'] = cached.etag;
        let res: FetchResponseLike;
        try {
            res = await this.timedFetch(`https://api.github.com/repos/${repo}/releases/latest`, headers, JSON_TIMEOUT_MS);
        } catch (err: any) {
            if (cached) return this.unwrap(repo, cached);
            throw err instanceof ApiError ? err : githubError(errReason(err));
        }
        if (res.status === 304 && cached) {
            cached.at = now;
            return this.unwrap(repo, cached);
        }
        if (res.status === 404) {
            this.noAsset.delete(repo);
            this.releases.set(repo, { at: now, release: null });
            return null;
        }
        if ((res.status === 403 || res.status === 429) && res.headers.get('x-ratelimit-remaining') === '0') {
            const until = Number(res.headers.get('x-ratelimit-reset')) * 1000 || now + 60_000;
            this.rateLimitedUntil = Math.max(this.rateLimitedUntil, until);
            if (cached) return this.unwrap(repo, cached);
            throw new RateLimited(until);
        }
        if (res.status !== 200) {
            if (cached) return this.unwrap(repo, cached);
            throw githubError(`HTTP ${res.status}`);
        }
        let json: any;
        try {
            json = JSON.parse((await this.readCapped(res, CATALOG_MAX_BYTES * 4)).toString('utf8'));
        } catch (err: any) {
            throw githubError(errReason(err));
        }
        // A release without a .zip is cached as a failure marker via the thrown ApiError, so keep the raw json parse lazy.
        const entry: ReleaseCache = { etag: res.headers.get('etag') || undefined, at: now, release: null };
        try {
            entry.release = this.parseRelease(repo, json);
        } catch (err) {
            this.releases.set(repo, { ...entry, release: null });
            this.noAsset.set(repo, err as ApiError);
            throw err;
        }
        this.noAsset.delete(repo);
        this.releases.set(repo, entry);
        return entry.release;
    }
    private noAsset = new Map<string, ApiError>();
    private unwrap(repo: string, c: ReleaseCache): Release | null {
        if (!c.release && this.noAsset.has(repo)) throw this.noAsset.get(repo)!;
        return c.release;
    }

    // ─── List ────────────────────────────────────────────────────────────

    private async icon(url?: string): Promise<string | null> {
        if (!url) return null;
        if (this.icons.has(url)) return this.icons.get(url)!;
        let out: string | null = null;
        try {
            const res = await this.timedFetch(url, { 'User-Agent': this.userAgent() }, JSON_TIMEOUT_MS);
            if (res.status === 200) {
                let mime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
                if (!ICON_MIME.includes(mime)) {
                    const ext = /\.(svg|png|jpe?g|webp)$/i.exec(new URL(url).pathname)?.[1]?.toLowerCase();
                    const byExt: Record<string, string> = { svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
                    mime = /^(text\/plain|application\/octet-stream)$/.test(mime) && ext ? byExt[ext] : '';
                }
                if (ICON_MIME.includes(mime)) {
                    const buf = await this.readCapped(res, ICON_MAX_BYTES);
                    out = `data:${mime};base64,${buf.toString('base64')}`;
                }
            }
        } catch { out = null; }
        this.icons.set(url, out);
        return out;
    }

    async list(opts: { refresh?: boolean } = {}): Promise<StoreList> {
        const refresh = !!opts.refresh;
        const cat = await this.catalog(refresh);
        const manager = this.deps.manager();
        const apps = await Promise.all(cat.entries.map(async (entry): Promise<StoreApp> => {
            const rec = manager.get(entry.id);
            const installed = rec ? { version: rec.version, source: rec.source_type } : null;
            const base = { ...entry, installed, iconData: await this.icon(entry.icon) };
            let latest: Release | null = null;
            let reason: string | undefined;
            try {
                latest = await this.latestRelease(entry.repo, refresh);
                if (!latest) reason = tr('Chưa có bản phát hành trên GitHub');
            } catch (err: any) {
                reason = err instanceof RateLimited ? rateLimitError(err.until).message : err?.message || errReason(err);
            }
            const pub: StoreLatest | null = latest ? {
                version: latest.version, tag: latest.tag, publishedAt: latest.publishedAt, notes: latest.notes,
                assetName: latest.assetName, assetSize: latest.assetSize, ...(latest.digest ? { digest: latest.digest } : {}),
            } : null;
            let state: StoreState;
            if (installed?.source === 'dev') state = 'dev';
            else if (!pub) state = 'unavailable';
            else if (entry.minDeplaoVersion && isValidSemver(entry.minDeplaoVersion) && isValidSemver(this.deps.appVersion()) && compareSemver(this.deps.appVersion(), entry.minDeplaoVersion) < 0) {
                state = 'unavailable';
                reason = tr('Cần Deplao {{version}} trở lên', { version: entry.minDeplaoVersion });
            } else if (!installed) state = 'install';
            else if (isValidSemver(pub.version) && isValidSemver(installed.version) ? compareSemver(pub.version, installed.version) > 0 : pub.version !== installed.version) state = 'update';
            else state = 'installed';
            return { ...base, latest: pub, state, ...(state === 'unavailable' && reason ? { reason } : {}) };
        }));
        const out: StoreList = { apps };
        if (cat.error) out.catalogError = cat.error;
        if (this.rateLimitedUntil > this.deps.now()) out.rateLimitedUntil = this.rateLimitedUntil;
        return out;
    }

    // ─── Install ─────────────────────────────────────────────────────────

    async install(id: string, onProgress?: (p: StoreProgress) => void): Promise<{ preview: InstallPreview & { origin: StoreOrigin } }> {
        const cat = await this.catalog(false);
        const entry = cat.entries.find(e => e.id === id);
        if (!entry) throw new ApiError(404, 'NOT_FOUND', tr('Không tìm thấy ứng dụng trong kho'));
        if (this.deps.manager().get(id)?.source_type === 'dev') throw new ApiError(409, 'CONFLICT', tr('Ứng dụng đang chạy từ thư mục phát triển'));
        return this.run(entry.repo, entry.id, id, onProgress);
    }

    async installRepo(input: string, onProgress?: (p: StoreProgress) => void): Promise<{ preview: InstallPreview & { origin: StoreOrigin } }> {
        const parsed = parseGithubRepo(input);
        if (!parsed) throw new ApiError(400, 'VALIDATION_ERROR', tr('Nhập địa chỉ GitHub dạng owner/repo'));
        const repo = `${parsed.owner}/${parsed.repo}`;
        return this.run(repo, null, repo, onProgress);
    }

    private async run(repo: string, catalogId: string | null, progressId: string, onProgress?: (p: StoreProgress) => void) {
        let release: Release | null;
        try {
            release = await this.latestRelease(repo, true);
        } catch (err) {
            if (err instanceof RateLimited) throw rateLimitError(err.until);
            throw err;
        }
        if (!release) throw new ApiError(404, 'NOT_FOUND', tr('Chưa có bản phát hành trên GitHub'));
        if (release.assetSize > DEFAULT_ZIP_LIMITS.maxZipBytes) throw new ApiError(413, 'PAYLOAD_TOO_LARGE', tr('Gói quá lớn ({{size}})', { size: sizeText(release.assetSize) }));

        const manager = this.deps.manager();
        const dir = path.join(manager.tmpRoot(), 'downloads');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `${crypto.randomUUID()}.zip`);
        let preview: InstallPreview;
        try {
            await this.download(release, file, progressId, onProgress);
            preview = manager.inspectZip(file);
        } finally {
            try { fs.rmSync(file, { force: true }); } catch { /* ignore */ }
        }
        if (catalogId && preview.manifest.id !== catalogId) {
            manager.cancelInstall(preview.token);
            throw new ApiError(409, 'CONFLICT', tr('Gói tải về là ứng dụng khác ({{id}}), không cài', { id: preview.manifest.id }));
        }
        if (manager.get(preview.manifest.id)?.source_type === 'dev') {
            manager.cancelInstall(preview.token);
            throw new ApiError(409, 'CONFLICT', tr('Ứng dụng đang chạy từ thư mục phát triển'));
        }
        return { preview: { ...preview, origin: { kind: 'github' as const, repo, tag: release.tag, version: release.version, url: release.url, catalog: !!catalogId } } };
    }

    private async download(release: Release, file: string, id: string, onProgress?: (p: StoreProgress) => void): Promise<void> {
        const max = DEFAULT_ZIP_LIMITS.maxZipBytes;
        const ac = new AbortController();
        let idle: NodeJS.Timeout | undefined;
        const bump = () => { if (idle) clearTimeout(idle); idle = setTimeout(() => ac.abort(), IDLE_TIMEOUT_MS); };
        const total = setTimeout(() => ac.abort(), TOTAL_TIMEOUT_MS);
        let fd: number | null = null;
        try {
            bump();
            const res = await this.request(release.downloadUrl, { 'User-Agent': this.userAgent(), Accept: 'application/octet-stream' }, ac.signal);
            if (res.status !== 200) throw githubError(`HTTP ${res.status}`);
            const len = Number(res.headers.get('content-length'));
            const totalBytes = Number.isFinite(len) && len > 0 ? len : release.assetSize;
            if (totalBytes > max) throw new ApiError(413, 'PAYLOAD_TOO_LARGE', tr('Gói quá lớn ({{size}})', { size: sizeText(totalBytes) }));
            fd = fs.openSync(file, 'w');
            const hash = crypto.createHash('sha256');
            let received = 0;
            let lastEmit = 0;
            for await (const c of chunks(res.body)) {
                bump();
                received += c.byteLength;
                if (received > max) throw new ApiError(413, 'PAYLOAD_TOO_LARGE', tr('Gói quá lớn ({{size}})', { size: sizeText(received) }));
                hash.update(c);
                fs.writeSync(fd, c);
                const t = this.deps.now();
                if (onProgress && t - lastEmit >= PROGRESS_THROTTLE_MS) { lastEmit = t; onProgress({ id, received, total: totalBytes }); }
            }
            onProgress?.({ id, received, total: received });
            const bad = (release.digest && release.digest !== `sha256:${hash.digest('hex')}`) || (release.assetSize > 0 && received !== release.assetSize);
            if (bad) throw new ApiError(502, 'UPSTREAM_ERROR', tr('Gói tải về bị hỏng, hãy thử lại'));
        } catch (err: any) {
            try { if (fd !== null) fs.closeSync(fd); } catch { /* ignore */ }
            fd = null;
            try { fs.rmSync(file, { force: true }); } catch { /* ignore */ }
            throw err instanceof ApiError ? err : githubError(errReason(err));
        } finally {
            if (idle) clearTimeout(idle);
            clearTimeout(total);
            try { if (fd !== null) fs.closeSync(fd); } catch { /* ignore */ }
        }
    }
}

export default PluginStore;
