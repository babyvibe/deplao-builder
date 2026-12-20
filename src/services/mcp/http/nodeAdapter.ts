/**
 * nodeAdapter.ts: Node http <-> web Request / Response, for the MCP SDK (docs/mcp/design.md §4).
 *
 * The SDK serves web-standard Request / Response. The official Node adapter pulls in hono, so this is the small piece
 * Deplao needs instead: read a bounded body, build a Request, and stream the Response back with proper backpressure.
 * An SSE response gets `X-Accel-Buffering: no` (so a tunnel does not hold the stream back) and its headers are flushed at
 * once. A client that goes away aborts the Request's signal and cancels the stream, which cancels the running tool.
 */
import type { IncomingMessage, ServerResponse } from 'http';

export class BodyTooLargeError extends Error {
    constructor(public readonly limit: number) {
        super(`Request body is larger than ${limit} bytes`);
        this.name = 'BodyTooLargeError';
    }
}

export class ClientGoneError extends Error {
    constructor() {
        super('The client closed the connection');
        this.name = 'ClientGoneError';
    }
}

/** Headers that belong to one HTTP hop and must not be copied between the Node message and the web objects. */
const HOP_BY_HOP = new Set([
    'connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'proxy-authorization', 'proxy-authenticate',
    'proxy-connection',
]);

/** Reads the whole request body, refusing more than `maxBytes` (Content-Length is checked first, then every chunk). */
export function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
        const declared = Number(req.headers['content-length']);
        if (Number.isFinite(declared) && declared > maxBytes) {
            reject(new BodyTooLargeError(maxBytes));
            return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        let settled = false;

        const finish = (action: () => void): void => {
            if (settled) return;
            settled = true;
            req.off('data', onData);
            req.off('end', onEnd);
            req.off('error', onError);
            req.off('close', onClose);
            action();
        };
        const onData = (chunk: Buffer): void => {
            size += chunk.length;
            if (size > maxBytes) {
                chunks.length = 0;
                finish(() => reject(new BodyTooLargeError(maxBytes)));
                return;
            }
            chunks.push(chunk);
        };
        const onEnd = (): void => finish(() => resolve(Buffer.concat(chunks, size)));
        const onError = (err: Error): void => finish(() => reject(err));
        const onClose = (): void => finish(() => reject(new ClientGoneError()));

        req.on('data', onData);
        req.on('end', onEnd);
        req.on('error', onError);
        req.on('close', onClose);
    });
}

/**
 * Node request + body -> web Request (always POST: the guard let nothing else through).
 * `omit` names headers that must not travel on: McpPlatform drops Authorization, so the token, once verified, is never
 * visible to the SDK or to any tool.
 */
export function toWebRequest(req: IncomingMessage, body: Buffer, url: string, signal: AbortSignal, omit: readonly string[] = []): Request {
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
        if (value === undefined || HOP_BY_HOP.has(name) || omit.includes(name)) continue;
        if (Array.isArray(value)) for (const v of value) headers.append(name, v);
        else headers.set(name, value);
    }
    // A Buffer is a valid fetch body at runtime; the DOM typings (renderer tsconfig) reject Buffer<ArrayBufferLike>, hence the cast.
    const payload = (body.length > 0 ? body : undefined) as unknown as RequestInit['body'];
    return new Request(url, { method: req.method || 'POST', headers, body: payload, signal });
}

function waitForDrainOrClose(res: ServerResponse): Promise<void> {
    return new Promise<void>(resolve => {
        const done = (): void => {
            res.off('drain', done);
            res.off('close', done);
            resolve();
        };
        res.once('drain', done);
        res.once('close', done);
    });
}

function isEventStream(contentType: string | null): boolean {
    return !!contentType && /^text\/event-stream\b/i.test(contentType);
}

function isJson(contentType: string | null): boolean {
    return !!contentType && /^application\/(?:[a-z0-9.+-]*\+)?json\b/i.test(contentType);
}

/**
 * Writes a web Response to the Node response. Resolves when the response is fully written or the client has gone.
 * `onClientGone` runs once when the client closes before the response finished (abort the tool, free the stream).
 */
export async function writeWebResponse(res: ServerResponse, response: Response, onClientGone?: () => void): Promise<void> {
    let gone = false;
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    const onClose = (): void => {
        if (res.writableFinished) return;
        gone = true;
        if (onClientGone) onClientGone();
        if (reader) reader.cancel().catch(() => undefined);
    };
    res.once('close', onClose);

    try {
        const contentType = response.headers.get('content-type');
        const stream = isEventStream(contentType);

        res.statusCode = response.status;
        response.headers.forEach((value, name) => {
            const key = name.toLowerCase();
            if (HOP_BY_HOP.has(key) || key === 'content-length') return;
            res.setHeader(name, value);
        });
        // A response with a body to hold in a cache would leak tool results; MCP replies are never cacheable.
        if (!response.headers.has('cache-control')) res.setHeader('Cache-Control', stream ? 'no-cache, no-transform' : 'no-store');
        if (stream) res.setHeader('X-Accel-Buffering', 'no');

        if (!response.body) {
            res.end();
            return;
        }
        reader = response.body.getReader();

        if (!stream && isJson(contentType)) {
            // A JSON body is complete once the stream ends: send it with a Content-Length instead of chunked encoding.
            const parts: Buffer[] = [];
            let size = 0;
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                parts.push(Buffer.from(value));
                size += value.length;
            }
            if (gone || res.destroyed) return;
            res.setHeader('Content-Length', String(size));
            res.end(Buffer.concat(parts, size));
            return;
        }

        // Anything else (SSE): headers out at once so the client sees the stream open, then frame by frame.
        res.flushHeaders();
        for (;;) {
            const { done, value } = await reader.read();
            if (done || gone) break;
            if (!res.write(Buffer.from(value))) await waitForDrainOrClose(res);
            if (gone || res.destroyed) break;
        }
        if (!gone && !res.destroyed) res.end();
    } finally {
        res.off('close', onClose);
        if (reader && gone) reader.cancel().catch(() => undefined);
    }
}

/** A JSON-RPC style error body, for answers Deplao gives before the SDK is involved (guards, 413, 500). */
export function sendJsonError(
    res: ServerResponse,
    status: number,
    message: string,
    extraHeaders: Record<string, string> = {},
    code = -32000,
): void {
    if (res.headersSent) {
        res.end();
        return;
    }
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }), 'utf8');
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Length', String(body.length));
    res.setHeader('Cache-Control', 'no-store');
    for (const [name, value] of Object.entries(extraHeaders)) res.setHeader(name, value);
    res.end(body);
}
