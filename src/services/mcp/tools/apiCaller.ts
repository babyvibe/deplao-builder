/**
 * apiCaller.ts: how MCP tools reach Deplao data (docs/mcp/design.md §8).
 *
 * A tool never touches a service or the database. It calls one API v1 operation (the same ones the Public API and the
 * plugins use), so IPC, permission checks, account scope, rate limits and send queues are exactly the ones of the app.
 * Phase A: in process, ApiPlatform.invoke(). Phase E (employee machine) swaps in a REST caller without touching a tool.
 */
import * as fs from 'fs';
import type { ApiCaller, ApiUploadResult, ApiUploadSource, QuickReplyFileRef } from '../contracts';
import type { Principal } from '../../api/types';
import { McpApiError } from './errors';
import { quickReplyFiles, sniffMedia, type QuickReplyFile } from './savedFiles';

/** The slice of ApiPlatform an in-process caller needs. Tests pass a fake. */
export interface ApiInvoker {
    invoke(target: string, input: {
        principal: Principal;
        params?: Record<string, any>;
        query?: Record<string, any>;
        body?: any;
        binary?: { maxBytes: number };
        requestId?: string;
        ip?: string;
        surface?: 'api' | 'mcp';
    }): Promise<{ status: number; payload: any }>;
}

/** What the upload store keeps about one file (the part an in-process caller reads). */
export interface UploadedFile {
    id: string;
    path: string;
    name: string;
    mime: string;
    size: number;
}

/** The slice of the UploadStore of ApiPlatform an in-process caller needs. Tests pass a fake. */
export interface UploadSink {
    saveBuffer(buf: Buffer, name: string, mime: string, principalId: string): Promise<UploadedFile>;
    saveFromUrl(url: string, principalId: string, maxBytes: number, opts: { allowPrivate?: boolean }): Promise<UploadedFile>;
    /** Copies a file of this machine. The path comes from a stored row, never from a tool. */
    saveFile(source: string, name: string, mime: string, principalId: string, maxBytes: number): Promise<UploadedFile>;
}

function platformInvoker(): ApiInvoker {
    // Lazy require: this module stays importable without the API stack (and without Electron) in tests.
    return require('../../api/ApiPlatform').default.getInstance();
}

function platformUploads(): UploadSink {
    return require('../../api/ApiPlatform').default.getInstance().uploads;
}

/** A downloaded picture of at most this size is handed back, so the tool can draw the preview of the approval card. */
const PREVIEW_SOURCE_MAX_BYTES = 10 * 1024 * 1024;

/** Where a stored path points to now (relative "media/..." paths, a data folder that moved to another drive). */
function storedPath(value: string): string {
    try {
        return require('../../file/FileStorageService').default.resolveAbsolutePath(value);
    } catch {
        return value; // tests: no Electron
    }
}

/** The first bytes of a file, enough to tell a picture or a video from anything else. */
async function headOf(file: string): Promise<Buffer> {
    const handle = await fs.promises.open(file, 'r');
    try {
        const head = Buffer.alloc(32);
        const { bytesRead } = await handle.read(head, 0, head.length, 0);
        return head.subarray(0, bytesRead);
    } finally {
        await handle.close();
    }
}

/** An ApiError of the upload store (it has a status and a code) becomes the error every tool already knows how to explain. */
function asApiError(err: unknown): unknown {
    if (err instanceof McpApiError) return err;
    const e = err as { status?: unknown; code?: unknown; message?: unknown; details?: unknown } | null;
    if (e && typeof e === 'object' && typeof e.status === 'number' && typeof e.code === 'string') {
        return new McpApiError(e.status, e.code, typeof e.message === 'string' ? e.message : '', e.details);
    }
    return err;
}

/** Calls the in-process API as one MCP connection's principal. One instance per tool call. */
export class InProcessApiCaller implements ApiCaller {
    constructor(
        private readonly principal: Principal,
        private readonly requestId: string,
        private readonly resolveInvoker: () => ApiInvoker = platformInvoker,
        private readonly resolveUploads: () => UploadSink = platformUploads,
    ) {}

    /**
     * Same owner string as the sendMessage route (`kind:id`), so the upload_id works for this connection and for nobody else.
     * A private-network URL is refused whatever api_allow_private_urls says: an AI agent never gets to reach the LAN.
     */
    async upload(source: ApiUploadSource, maxBytes: number): Promise<ApiUploadResult> {
        const principalId = `${this.principal.kind}:${this.principal.id}`;
        try {
            const uploads = this.resolveUploads();
            if ('url' in source) {
                return await this.withContent(await uploads.saveFromUrl(source.url, principalId, maxBytes, { allowPrivate: false }));
            }
            if ('quickReply' in source) {
                const file = await this.quickReplyFile(source.quickReply);
                if ('url' in file.source) {
                    return await this.withContent(await uploads.saveFromUrl(file.source.url, principalId, maxBytes, { allowPrivate: false }));
                }
                const path = storedPath(file.source.path);
                const head = await headOf(path).catch(() => null);
                if (!head) throw new McpApiError(404, 'NOT_FOUND', 'The file of this quick reply is no longer on this computer.');
                const type = sniffMedia(head);
                if (!type) throw new McpApiError(415, 'UNSUPPORTED_MEDIA', 'The file of this quick reply is not a picture or a video.');
                return await this.withContent(await uploads.saveFile(path, file.name, type.mime, principalId, maxBytes));
            }
            if (source.data.length > maxBytes) throw new McpApiError(413, 'PAYLOAD_TOO_LARGE', 'The file is too large.');
            const saved = await uploads.saveBuffer(source.data, source.filename, source.mime, principalId);
            return { uploadId: saved.id, name: saved.name, mime: saved.mime, size: saved.size };
        } catch (err) {
            throw asApiError(err);
        }
    }

    /** An upload, with its bytes when it is a picture small enough to show. */
    private async withContent(saved: UploadedFile): Promise<ApiUploadResult> {
        const result: ApiUploadResult = { uploadId: saved.id, name: saved.name, mime: saved.mime, size: saved.size };
        if (/^image\//i.test(saved.mime) && saved.size > 0 && saved.size <= PREVIEW_SOURCE_MAX_BYTES) {
            try { result.content = await fs.promises.readFile(saved.path); } catch { /* no preview, the upload itself is fine */ }
        }
        return result;
    }

    /**
     * One file of a saved quick reply, read again from the quick reply itself through the API: the account limits of the
     * connection apply, and a quick reply that was deleted, changed or switched off since it was listed is not used.
     */
    private async quickReplyFile(ref: QuickReplyFileRef): Promise<QuickReplyFile> {
        const rows = unwrapApi<any[]>(await this.call(ref.onZalo ? 'listZaloQuickMessages' : 'listQuickMessages', { params: { accountId: ref.accountId } }));
        const row = (Array.isArray(rows) ? rows : []).find(item => Number(item?.id) === ref.replyId && item?.isActive !== false);
        const file = quickReplyFiles(ref.onZalo ? row?.images : row?.media).find(item => item.index === ref.index);
        if (!file) throw new McpApiError(404, 'NOT_FOUND', 'This quick reply or its file no longer exists.');
        return file;
    }

    call(target: string, input: {
        params?: Record<string, any>;
        query?: Record<string, any>;
        body?: any;
        binary?: { maxBytes: number };
    } = {}): Promise<{ status: number; payload: any }> {
        return this.resolveInvoker().invoke(target, {
            principal: this.principal,
            params: input.params,
            query: input.query,
            body: input.body,
            binary: input.binary,
            requestId: this.requestId,
            // Not a network address: marks the call as coming from the MCP server in the API request log.
            ip: 'mcp',
            // 'mcp' is gated by mcp_enabled instead of api_enabled, so MCP keeps working with the HTTP API switched off.
            surface: 'mcp',
        });
    }
}

/** API envelope → data. An error envelope becomes a McpApiError that the registry turns into guidance for the agent. */
export function unwrapApi<T = any>(res: { status: number; payload: any }): T {
    const payload = res?.payload;
    if (payload && payload.success === true) return payload.data as T;
    const error = payload && payload.error ? payload.error : {};
    throw new McpApiError(
        Number(res?.status) || 500,
        typeof error.code === 'string' && error.code ? error.code : 'UPSTREAM_ERROR',
        typeof error.message === 'string' ? error.message : '',
        error.details,
    );
}

export interface ApiPage<T> {
    data: T;
    pagination?: Record<string, any>;
}

/** Like unwrapApi, and keeps the pagination block (limit, has_more, next_offset, next_before). */
export function unwrapApiPaged<T = any>(res: { status: number; payload: any }): ApiPage<T> {
    const data = unwrapApi<T>(res);
    const pagination = res.payload && typeof res.payload.pagination === 'object' ? res.payload.pagination : undefined;
    return pagination ? { data, pagination } : { data };
}

/** Runs `fn` over `items` with at most `limit` in flight (for fan-out over accounts). Results keep the input order. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
    const results = new Array<R>(items.length);
    let next = 0;
    const worker = async (): Promise<void> => {
        for (;;) {
            const index = next++;
            if (index >= items.length) return;
            results[index] = await fn(items[index], index);
        }
    };
    const workers = Math.max(1, Math.min(Math.floor(limit) || 1, items.length));
    await Promise.all(Array.from({ length: workers }, () => worker()));
    return results;
}
