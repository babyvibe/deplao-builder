/**
 * tomlConfig.ts: the TOML half of autoConfigure.ts, for ChatGPT (Codex), whose MCP servers live in ~/.codex/config.toml as
 * [mcp_servers.<name>] tables (docs/mcp/research.md section 3.5). There is no TOML library in the app. This file has a scanner
 * that knows enough TOML to tell where every table header and every key starts and ends (strings, multi-line strings, arrays and
 * inline tables included), and an editor that adds or removes whole lines of the one server table, never a character of
 * anything else.
 *
 *  - write: the [mcp_servers.deplao] table gets the lines from the catalog (address + Authorization header). The keys that say
 *    how to reach the server (REPLACED_KEYS) go first, so an old entry that read the token from an environment variable cannot
 *    win over the new token. Its other keys (timeouts, enabled_tools, default_tools_approval_mode...) and its
 *    [mcp_servers.deplao.tools.*] tables stay: they are the person's choices in ChatGPT. No such table yet: a new one goes at
 *    the end of the file (before its sub-tables when only those are there);
 *  - remove: the table and its sub-tables go, with the blank lines around them;
 *  - refused ('layout'): servers written in a form that is not a matter of whole lines: `mcp_servers = { ... }` or
 *    `mcp_servers.x = ...` in the root table, `deplao = { ... }` or `deplao.x = ...` under [mcp_servers], [[mcp_servers...]]
 *    arrays. The person then pastes by hand;
 *  - checked: the result is scanned again. Every statement outside the server comes out with the same text in the same order,
 *    and the server holds exactly the meant lines, or nothing is returned.
 *
 * Text in, text out: no file system here. The byte order mark is the caller's business (text never starts with one).
 */

/** Why a config.toml is not edited: 'parse' = not TOML as far as the scanner can tell, 'layout' = see the header comment. */
export class TomlConfigError extends Error {
    constructor(public readonly reason: 'parse' | 'layout', message: string) {
        super(message);
        this.name = 'TomlConfigError';
    }
}

/** One table header or one key/value of the file. */
export interface TomlStatement {
    kind: 'header' | 'keyval';
    /** [[...]]: an element of an array of tables. */
    arrayOfTables: boolean;
    /** A header: the path of its table. A key/value: its key, dotted parts split, relative to its table. Quoted parts are decoded. */
    keys: string[];
    /** The table a key/value belongs to ([] = the root table). A header: its own path. */
    table: string[];
    /** Offset of the start of the line the statement begins on. */
    start: number;
    /** Offset after the line break that ends its last line (the end of the text when it has none). */
    end: number;
}

/** Arrays and inline tables nested deeper than this are refused (no config needs it; the scanner recurses). */
const MAX_DEPTH = 64;

const ESCAPES: Readonly<Record<string, string>> = {
    b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', e: '\u001b', '"': '"', '\\': '\\',
};

function fail(message: string): never {
    throw new TomlConfigError('parse', message);
}

function isBareKeyChar(c: string): boolean {
    return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c === '_' || c === '-' || c > '\u007f';
}

/** Numbers, booleans, dates and times are one run of these. */
function isValueChar(c: string): boolean {
    return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c === '_' || c === '+' || c === '-' || c === '.' || c === ':';
}

/**
 * Splits the text into its statements. Throws TomlConfigError('parse') where the text is not TOML. Accepts what TOML 1.1 added
 * (line breaks and a trailing comma in inline tables, \e and \xHH escapes): that only ever lets through a file the scanner can
 * still read exactly.
 */
export function scanToml(text: string): TomlStatement[] {
    const n = text.length;
    const out: TomlStatement[] = [];
    let i = 0;
    let table: string[] = [];

    /** Length of the line break at `p` (1 for \n, 2 for \r\n), 0 when there is none. */
    const lineBreakAt = (p: number): number => (text[p] === '\n' ? 1 : text[p] === '\r' && text[p + 1] === '\n' ? 2 : 0);
    const skipSpaces = (): void => {
        while (i < n && (text[i] === ' ' || text[i] === '\t')) i++;
    };
    const skipComment = (): void => {
        if (text[i] !== '#') return;
        while (i < n && lineBreakAt(i) === 0) i++;
    };
    /** Spaces, comments and line breaks: what may sit between the items of an array. */
    const skipBlank = (): void => {
        for (;;) {
            skipSpaces();
            skipComment();
            const length = i < n ? lineBreakAt(i) : 0;
            if (length === 0) return;
            i += length;
        }
    };
    /** The rest of a statement's line (spaces, maybe a comment, the line break). Returns the offset after it. */
    const endLine = (): number => {
        skipSpaces();
        skipComment();
        if (i >= n) return n;
        const length = lineBreakAt(i);
        if (length === 0) fail('Unexpected text after a statement');
        i += length;
        return i;
    };

    /** A one-line string ("..." or '...') at i. Returns its value when `decode`, else ''. */
    const oneLineString = (decode: boolean): string => {
        const quote = text[i];
        i++;
        let value = '';
        for (;;) {
            if (i >= n || text[i] === '\n' || text[i] === '\r') fail('Unterminated string');
            const c = text[i];
            if (c === quote) {
                i++;
                return value;
            }
            if (c === '\\' && quote === '"') {
                const next = text[i + 1];
                if (next === undefined || next === '\n' || next === '\r') fail('Unterminated string');
                if (!decode) {
                    i += 2;
                    continue;
                }
                if (next === 'u' || next === 'U' || next === 'x') {
                    const length = next === 'u' ? 4 : next === 'U' ? 8 : 2;
                    const hex = text.slice(i + 2, i + 2 + length);
                    if (hex.length !== length || !/^[0-9A-Fa-f]+$/.test(hex)) fail('Bad escape');
                    const code = parseInt(hex, 16);
                    if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) fail('Bad escape');
                    value += String.fromCodePoint(code);
                    i += 2 + length;
                    continue;
                }
                if (!Object.prototype.hasOwnProperty.call(ESCAPES, next)) fail('Bad escape');
                value += ESCAPES[next];
                i += 2;
                continue;
            }
            if (decode) value += c;
            i++;
        }
    };

    /** A multi-line string ("""...""" or '''...''') at i, skipped. Up to two quotes may sit right before the closing three. */
    const multiLineString = (): void => {
        const quote = text[i];
        i += 3;
        for (;;) {
            if (i >= n) fail('Unterminated multi-line string');
            const c = text[i];
            if (c === '\\' && quote === '"') {
                i += 2;
                continue;
            }
            if (c !== quote) {
                i++;
                continue;
            }
            let run = 0;
            while (text[i + run] === quote) run++;
            i += run;
            if (run >= 3) {
                if (run > 5) fail('Too many quotes after a multi-line string');
                return;
            }
        }
    };

    const simpleKey = (): string => {
        const c = text[i];
        if (c === '"' || c === "'") {
            if (text.startsWith(c.repeat(3), i)) fail('A multi-line string cannot be a key');
            return oneLineString(true);
        }
        const start = i;
        while (i < n && isBareKeyChar(text[i])) i++;
        if (i === start) fail('Expected a key');
        return text.slice(start, i);
    };

    /** a.b."c d": the parts, decoded. Leaves i after the spaces that follow the key. */
    const dottedKey = (): string[] => {
        const keys = [simpleKey()];
        for (;;) {
            skipSpaces();
            if (text[i] !== '.') return keys;
            i++;
            skipSpaces();
            keys.push(simpleKey());
        }
    };

    const value = (depth: number): void => {
        if (depth > MAX_DEPTH) fail('Nested too deeply');
        const c = text[i];
        if (c === '"' || c === "'") {
            if (text.startsWith(c.repeat(3), i)) multiLineString();
            else oneLineString(false);
            return;
        }
        if (c === '[') {
            i++;
            for (;;) {
                skipBlank();
                if (i >= n) fail('Unterminated array');
                if (text[i] === ']') {
                    i++;
                    return;
                }
                value(depth + 1);
                skipBlank();
                if (text[i] === ',') {
                    i++;
                    continue;
                }
                if (text[i] === ']') {
                    i++;
                    return;
                }
                fail('Expected , or ] in an array');
            }
        }
        if (c === '{') {
            i++;
            for (;;) {
                skipBlank();
                if (i >= n) fail('Unterminated inline table');
                if (text[i] === '}') {
                    i++;
                    return;
                }
                dottedKey();
                if (text[i] !== '=') fail('Expected = in an inline table');
                i++;
                skipSpaces();
                value(depth + 1);
                skipBlank();
                if (text[i] === ',') {
                    i++;
                    continue;
                }
                if (text[i] === '}') {
                    i++;
                    return;
                }
                fail('Expected , or } in an inline table');
            }
        }
        const start = i;
        while (i < n && isValueChar(text[i])) i++;
        if (i === start) fail('Expected a value');
        // A date and a time may be separated by a space instead of a T.
        if (/^\d{4}-\d{2}-\d{2}$/.test(text.slice(start, i)) && text[i] === ' ' && /^\d{2}:/.test(text.slice(i + 1, i + 4))) {
            i++;
            while (i < n && isValueChar(text[i])) i++;
        }
    };

    while (i < n) {
        const start = i;
        skipSpaces();
        skipComment();
        if (i >= n) break;
        const length = lineBreakAt(i);
        if (length > 0) {
            i += length;
            continue;
        }
        if (text[i] === '[') {
            const arrayOfTables = text[i + 1] === '[';
            i += arrayOfTables ? 2 : 1;
            skipSpaces();
            const keys = dottedKey();
            if (arrayOfTables ? !text.startsWith(']]', i) : text[i] !== ']') fail('Unterminated table header');
            i += arrayOfTables ? 2 : 1;
            out.push({ kind: 'header', arrayOfTables, keys, table: keys, start, end: endLine() });
            table = keys;
            continue;
        }
        const keys = dottedKey();
        if (text[i] !== '=') fail('Expected =');
        i++;
        skipSpaces();
        value(0);
        out.push({ kind: 'keyval', arrayOfTables: false, keys, table, start, end: endLine() });
    }
    return out;
}

// ─── The server table ────────────────────────────────────────────────────────

/**
 * Keys of a server table that say how to reach the server: writing the entry replaces all of them (stdio keys included, so an
 * entry cannot end up with both a command and an address). `enabled` goes too: writing the entry again switches it back on.
 */
const REPLACED_KEYS: ReadonlySet<string> = new Set([
    'url', 'http_headers', 'env_http_headers', 'http_headers_helper', 'bearer_token_env_var', 'bearer_token',
    'command', 'args', 'env', 'env_vars', 'cwd', 'enabled',
]);

/** 'main': the [<servers>.<name>] header. 'main-key': a key of that table. 'sub': a header or key of a table below it. */
type Role = 'main' | 'main-key' | 'sub' | null;

function samePath(a: readonly string[], b: readonly string[]): boolean {
    return a.length === b.length && a.every((part, index) => part === b[index]);
}

function below(pathOf: readonly string[], prefix: readonly string[]): boolean {
    return pathOf.length > prefix.length && prefix.every((part, index) => part === pathOf[index]);
}

/** Where a statement stands with respect to the server table `server` (['mcp_servers', 'deplao']). */
function roleOf(statement: TomlStatement, server: readonly string[]): Role {
    if (statement.kind === 'header') {
        if (samePath(statement.keys, server)) return 'main';
        return below(statement.keys, server) ? 'sub' : null;
    }
    if (samePath(statement.table, server)) return 'main-key';
    return below(statement.table, server) ? 'sub' : null;
}

/** Scans and refuses the layouts the editor does not handle (see the header comment). */
function scanServers(text: string, server: readonly string[]): TomlStatement[] {
    let statements: TomlStatement[];
    try {
        statements = scanToml(text);
    } catch (err) {
        if (err instanceof TomlConfigError) throw err;
        fail('Config file cannot be read as TOML');
    }
    const [servers, name] = server;
    let mains = 0;
    for (const statement of statements) {
        if (statement.kind === 'header') {
            if (statement.arrayOfTables && statement.keys[0] === servers) {
                throw new TomlConfigError('layout', 'The servers are an array of tables');
            }
            if (samePath(statement.keys, server) && ++mains > 1) fail('The server table is defined twice');
        } else if (statement.table.length === 0 && statement.keys[0] === servers) {
            throw new TomlConfigError('layout', 'The servers are set in the root table');
        } else if (samePath(statement.table, [servers]) && statement.keys[0] === name) {
            throw new TomlConfigError('layout', 'The server is set as a key of the servers table');
        }
    }
    return statements;
}

/** What detection needs: `configured` = the server's own table is there, `present` = any line of it is. */
export function inspectServerToml(text: string, server: readonly string[]): { configured: boolean; present: boolean } {
    const statements = scanServers(text, server);
    return {
        configured: statements.some(statement => roleOf(statement, server) === 'main'),
        present: statements.some(statement => roleOf(statement, server) !== null),
    };
}

// ─── Text edits ──────────────────────────────────────────────────────────────

interface Range {
    start: number;
    end: number;
}

function eolOf(text: string): string {
    const lf = text.indexOf('\n');
    return lf > 0 && text[lf - 1] === '\r' ? '\r\n' : '\n';
}

/** Start of the line before the one that starts at `lineStart` (which must follow a line break). */
function previousLineStart(text: string, lineStart: number): number {
    return lineStart < 2 ? 0 : text.lastIndexOf('\n', lineStart - 2) + 1;
}

/** The line before `lineStart` holds nothing but spaces. */
function blankLineBefore(text: string, lineStart: number): boolean {
    return lineStart > 0 && /^[ \t]*\r?\n$/.test(text.slice(previousLineStart(text, lineStart), lineStart));
}

/** Offset after the lines holding nothing but spaces that start at `from` (a line start). */
function blankLinesAfter(text: string, from: number): number {
    let p = from;
    for (;;) {
        let q = p;
        while (q < text.length && (text[q] === ' ' || text[q] === '\t')) q++;
        if (q >= text.length) return q;
        if (text[q] === '\n') p = q + 1;
        else if (text[q] === '\r' && text[q + 1] === '\n') p = q + 2;
        else return p;
    }
}

/** Start of the lines holding nothing but spaces that end at `to` (a line start). */
function blankLinesBefore(text: string, to: number): number {
    let p = to;
    while (blankLineBefore(text, p)) p = previousLineStart(text, p);
    return p;
}

/** End of the section a header starts: its last key/value before the next header (the comments after it stay with the next one). */
function sectionEnd(statements: TomlStatement[], index: number): number {
    let end = statements[index].end;
    for (let k = index + 1; k < statements.length && statements[k].kind === 'keyval'; k++) end = statements[k].end;
    return end;
}

/** The indexes of the statements of the section a header starts. */
function sectionIndexes(statements: TomlStatement[], index: number): number[] {
    const indexes = [index];
    for (let k = index + 1; k < statements.length && statements[k].kind === 'keyval'; k++) indexes.push(k);
    return indexes;
}

/**
 * Whole sections to remove. Sections with only blank lines between them are joined first; then each piece is widened over blank
 * lines so that none are doubled or left at the end: the blank lines after it go when it starts the file or a blank line comes
 * before it (that one stays as the separator); at the end of the file the blank lines before it go.
 */
function sectionRanges(text: string, sections: Range[]): Range[] {
    const joined: Range[] = [];
    for (const section of [...sections].sort((a, b) => a.start - b.start)) {
        const last = joined[joined.length - 1];
        if (last && blankLinesAfter(text, last.end) >= section.start) last.end = Math.max(last.end, section.end);
        else joined.push({ ...section });
    }
    return joined.map(({ start, end }) => {
        const after = blankLinesAfter(text, end);
        if (after >= text.length) return { start: blankLinesBefore(text, start), end: text.length };
        if (start === 0 || blankLineBefore(text, start)) return { start, end: after };
        return { start, end };
    });
}

/** The text without the ranges (they may overlap or touch). */
function cut(text: string, ranges: Range[]): string {
    let out = '';
    let cursor = 0;
    for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
        if (range.end <= cursor) continue;
        out += text.slice(cursor, Math.max(range.start, cursor));
        cursor = range.end;
    }
    return out + text.slice(cursor);
}

// ─── Checking the result ─────────────────────────────────────────────────────

/** A statement of the server as the check sees it. */
interface Line {
    role: Role;
    /** The statement's text, without the line break after it. */
    raw: string;
}

interface Item extends Line {
    /** Kind, table and key path: the same text in another table is another statement. */
    where: string;
}

function itemOf(text: string, statement: TomlStatement, server: readonly string[]): Item {
    return {
        role: roleOf(statement, server),
        where: JSON.stringify([statement.kind, statement.arrayOfTables, statement.table, statement.keys]),
        raw: text.slice(statement.start, statement.end).replace(/\r?\n$/, ''),
    };
}

function sameOutside(a: Item[], b: Item[]): boolean {
    return a.length === b.length && a.every((item, index) => item.where === b[index].where && item.raw === b[index].raw);
}

function sameInside(a: Line[], b: Line[]): boolean {
    return a.length === b.length && a.every((item, index) => item.role === b[index].role && item.raw === b[index].raw);
}

/**
 * The edit came out as meant: `next` scans, everything outside the server is what it was (same text, same order, same tables),
 * and the server's statements are `expected`. Throws otherwise.
 */
function verify(text: string, before: TomlStatement[], next: string, server: readonly string[], expected: Line[]): void {
    const after = scanServers(next, server);
    const items = (source: string, statements: TomlStatement[]) => statements.map(statement => itemOf(source, statement, server));
    const old = items(text, before).filter(item => item.role === null);
    const now = items(next, after);
    if (!sameOutside(old, now.filter(item => item.role === null)) || !sameInside(now.filter(item => item.role !== null), expected)) {
        fail('Config file would not come out as intended');
    }
}

// ─── Public edits ────────────────────────────────────────────────────────────

/** The lines of the server table: its header ("[mcp_servers.deplao]") and its keys ("url = ...", "http_headers = ..."). */
export interface TomlServerLines {
    header: string;
    body: string[];
}

/** The text with the server table holding `lines` (see the header comment). Throws TomlConfigError. */
export function writeServerToml(text: string, server: readonly string[], lines: TomlServerLines): string {
    const before = scanServers(text, server);
    const eol = eolOf(text);

    // 1. What the new lines replace: the connection keys of the table, and the sub-tables named after them ([...env] and so on).
    const keys: Range[] = [];
    const sections: Range[] = [];
    const removed = new Set<number>();
    before.forEach((statement, index) => {
        const role = roleOf(statement, server);
        if (role === 'main-key' && REPLACED_KEYS.has(statement.keys[0])) {
            keys.push({ start: statement.start, end: statement.end });
            removed.add(index);
        } else if (role === 'sub' && statement.kind === 'header' && REPLACED_KEYS.has(statement.keys[server.length])) {
            sections.push({ start: statement.start, end: sectionEnd(before, index) });
            for (const k of sectionIndexes(before, index)) removed.add(k);
        }
    });
    const trimmed = cut(text, [...keys, ...sectionRanges(text, sections)]);

    // 2. The new lines: right under the table's header, or a new table.
    const statements = scanServers(trimmed, server);
    const main = statements.find(statement => roleOf(statement, server) === 'main');
    const firstSub = statements.find(statement => roleOf(statement, server) === 'sub');
    const block = (list: string[]) => list.map(line => line + eol).join('');
    let next: string;
    if (main) {
        const lead = trimmed.slice(main.start, main.end).endsWith('\n') ? '' : eol;
        next = trimmed.slice(0, main.end) + lead + block(lines.body) + trimmed.slice(main.end);
    } else if (firstSub) {
        next = trimmed.slice(0, firstSub.start) + block([lines.header, ...lines.body]) + eol + trimmed.slice(firstSub.start);
    } else if (/^[ \t\r\n]*$/.test(trimmed)) {
        next = block([lines.header, ...lines.body]);
    } else {
        let base = trimmed;
        if (!base.endsWith('\n')) base += eol;
        if (!blankLineBefore(base, base.length)) base += eol;
        next = base + block([lines.header, ...lines.body]);
    }

    // 3. Check: the kept lines of the server, with the new ones under its header.
    const kept = before
        .map((statement, index) => ({ statement, index }))
        .filter(({ statement, index }) => roleOf(statement, server) !== null && !removed.has(index))
        .map(({ statement }) => itemOf(text, statement, server));
    const body: Line[] = lines.body.map(raw => ({ role: 'main-key', raw }));
    const at = kept.findIndex(item => item.role === 'main');
    const expected: Line[] = at >= 0
        ? [...kept.slice(0, at + 1), ...body, ...kept.slice(at + 1)]
        : [{ role: 'main', raw: lines.header }, ...body, ...kept];
    verify(text, before, next, server, expected);
    return next;
}

/** The text without the server table and its sub-tables. No such table: the text as it is. Throws TomlConfigError. */
export function removeServerToml(text: string, server: readonly string[]): string {
    const before = scanServers(text, server);
    const sections: Range[] = [];
    before.forEach((statement, index) => {
        if (statement.kind === 'header' && roleOf(statement, server) !== null) {
            sections.push({ start: statement.start, end: sectionEnd(before, index) });
        }
    });
    if (sections.length === 0) return text;
    const next = cut(text, sectionRanges(text, sections));
    verify(text, before, next, server, []);
    return next;
}
