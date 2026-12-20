/**
 * paths.ts: nothing that points into this machine ever reaches an agent (docs/mcp/tools.md §1).
 *
 * The API routes already build messages with publicMessage (routes/common.ts), and formatMessage runs it once more on every
 * message it presents. This is the last pass over every text and every structuredContent a tool returns, in case a new
 * field, a note or a quote slipped a path through:
 *  - keys that name a place on this machine are dropped (local_paths, localPath, imageLocalPath, filePath, thumbLocal...);
 *  - a string that is a local-media:// or file:// address or an absolute path (C:\..., \\server\share, /Users/..., /home/...)
 *    is dropped from structured data, and replaced by a short marker inside longer text;
 *  - fields that carry what people wrote (text, snippet, names...) are never dropped, their paths are replaced by the marker,
 *    so a required field of a tool's output cannot disappear because a customer typed a path.
 */

/** Keys that hold a place on this machine. */
const MACHINE_KEY = /local[_-]?(?:paths?|uri|url)$|^_?(?:file|thumb|thumbnail|save|cache|image|media|video|audio)[_-]?path$|^thumb[_-]?local/i;

/** A whole value that points into this machine. */
const MACHINE_VALUE = /^(?:[A-Za-z]:[\\/]|\\\\[^\\\s]|file:|local-media:|\/(?:Users|home|root|tmp|var|private|mnt|Volumes|opt)\/)/i;

/**
 * The same, found inside longer text. The lookbehinds keep URLs such as https://host/home/x and words such as "data:/x" out.
 * `file:` alone ("File: report.pdf") is only a path when an address follows right after it.
 */
const INLINE_SCHEME = /\b(?:local-media:[^\s"'<>)\]]+|file:\/{1,3}[^\s"'<>)\]]*)/gi;
const INLINE_DRIVE = /(?<![\w/:.\\])[A-Za-z]:[\\/][^\s"'<>|*?)\]]+/g;
const INLINE_UNC = /(?<![\w\\])\\\\[^\\\s"'<>|*?)\]]+(?:\\[^\\\s"'<>|*?)\]]*)*/g;
const INLINE_UNIX = /(?<![\w/:.\\])\/(?:Users|home|root|tmp|var|private|mnt|Volumes|opt)\/[^\s"'<>|*?)\]]+/g;

export const PATH_MARKER = '[local path removed]';

/** Text with every machine address and absolute path replaced by a marker. */
export function redactPathsInText(text: string): string {
    if (!text) return text;
    return text
        .replace(INLINE_SCHEME, PATH_MARKER)
        .replace(INLINE_DRIVE, PATH_MARKER)
        .replace(INLINE_UNC, PATH_MARKER)
        .replace(INLINE_UNIX, PATH_MARKER);
}

/**
 * Fields that carry what people wrote (or names of things the tools list): a value that looks like a path is redacted in
 * place instead of dropping the field.
 */
const TEXT_KEYS = new Set([
    'text', 'preview', 'snippet', 'content', 'caption', 'title', 'name', 'sender', 'sender_name', 'body', 'message', 'note', 'notes',
    'description', 'last_message', 'display_name', 'alias', 'thread_name', 'account_name', 'keyword', 'label', 'labels',
    'query', 'file_name', 'emoji',
]);

function clean(value: unknown, key: string, depth: number): unknown {
    if (value === null || value === undefined || depth > 12) return value;
    if (typeof value === 'string') {
        if (!TEXT_KEYS.has(key) && MACHINE_VALUE.test(value.trim())) return undefined;
        return redactPathsInText(value);
    }
    if (Array.isArray(value)) {
        const out: unknown[] = [];
        for (const item of value) {
            const kept = clean(item, key, depth + 1);
            if (kept !== undefined) out.push(kept);
        }
        return out;
    }
    if (typeof value !== 'object') return value;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (MACHINE_KEY.test(k)) continue;
        const kept = clean(v, k, depth + 1);
        if (kept !== undefined) out[k] = kept;
    }
    return out;
}

/** A copy of `value` (a string, or any JSON-like data) without machine paths. The input is never changed. */
export function stripMachinePaths<T>(value: T): T {
    if (typeof value === 'string') return redactPathsInText(value) as unknown as T;
    return clean(value, '', 0) as T;
}
