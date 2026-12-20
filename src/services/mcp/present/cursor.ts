/**
 * cursor.ts: opaque page cursors (docs/mcp/tools.md §1).
 *
 * A cursor is base64url JSON `{ v, k, q, s }`: version, tool kind, a fingerprint of the query it belongs to, and the state
 * the tool needs to continue (per-account offsets, a `before` time...). The agent only passes it back. A cursor that is
 * damaged, from another tool, or from a different query is refused with guidance instead of silently giving wrong pages.
 */
import { createHash } from 'crypto';
import type { z } from 'zod';
import { McpToolError } from '../tools/errors';

export const CURSOR_VERSION = 1;
/** Longest cursor accepted (the tools declare the same limit in their input schema). */
export const MAX_CURSOR_CHARS = 4000;

export class CursorError extends McpToolError {
    constructor() {
        super(
            'INVALID_CURSOR',
            'The cursor is not valid for this call (damaged, or it came from a different search). Call the tool again without cursor and with the same filters to start from the first page.',
        );
        this.name = 'CursorError';
    }
}

/** Short stable id of the query a cursor belongs to. Same arguments give the same value. */
export function fingerprintOf(parts: unknown): string {
    return createHash('sha1').update(JSON.stringify(parts ?? null)).digest('hex').slice(0, 12);
}

export function encodeCursor(kind: string, fingerprint: string, state: Record<string, unknown>): string {
    const json = JSON.stringify({ v: CURSOR_VERSION, k: kind, q: fingerprint, s: state });
    return Buffer.from(json, 'utf8').toString('base64url');
}

/** The state of a cursor, checked against the tool kind, the query fingerprint and (optionally) a zod schema of the state. */
export function decodeCursor<T = Record<string, unknown>>(
    cursor: string,
    kind: string,
    fingerprint: string,
    schema?: z.ZodType<T>,
): T {
    if (typeof cursor !== 'string' || cursor.length === 0 || cursor.length > MAX_CURSOR_CHARS || !/^[A-Za-z0-9_-]+$/.test(cursor)) {
        throw new CursorError();
    }
    let parsed: any;
    try {
        parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    } catch {
        throw new CursorError();
    }
    if (!parsed || typeof parsed !== 'object' || parsed.v !== CURSOR_VERSION || parsed.k !== kind || parsed.q !== fingerprint) {
        throw new CursorError();
    }
    const state = parsed.s;
    if (!state || typeof state !== 'object' || Array.isArray(state)) throw new CursorError();
    if (!schema) return state as T;
    const checked = schema.safeParse(state);
    if (!checked.success) throw new CursorError();
    return checked.data;
}
