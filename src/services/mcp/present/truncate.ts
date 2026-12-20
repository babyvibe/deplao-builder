/**
 * truncate.ts: keeps tool results small enough for an agent (docs/mcp/tools.md §1, design.md §4).
 *
 * Limits: a preview is at most 160 characters, one message at most 4000, and a whole text result about 8000 tokens
 * (Claude Code warns at 10000 and cuts at 25000). Vietnamese text costs roughly 3 characters per token, hence the budget
 * of 24000 characters. A cut is always visible: the text ends with a note that says how to get the rest.
 */

export const PREVIEW_CHARS = 160;
export const MESSAGE_CHARS = 4000;
export const RESULT_BUDGET_CHARS = 24_000;

const ELLIPSIS = '\u2026';

/** Never ends a cut string in the middle of a surrogate pair (an emoji). */
function safeSlice(text: string, end: number): string {
    if (end >= text.length) return text;
    let cut = Math.max(0, end);
    const code = text.charCodeAt(cut - 1);
    if (cut > 0 && code >= 0xd800 && code <= 0xdbff) cut -= 1;
    return text.slice(0, cut);
}

/** Every run of whitespace (line breaks included) becomes one space. */
export function collapse(text: unknown): string {
    if (text === null || text === undefined) return '';
    return String(text).replace(/\s+/g, ' ').trim();
}

/** One line of at most `max` characters; a cut ends with an ellipsis that counts inside `max`. */
export function preview(text: unknown, max: number = PREVIEW_CHARS): string {
    const line = collapse(text);
    if (line.length <= max) return line;
    return `${safeSlice(line, max - 1).trimEnd()}${ELLIPSIS}`;
}

export interface Clipped {
    text: string;
    /** Characters that did not fit. 0 when nothing was cut. */
    cut: number;
}

/**
 * A whole message: line breaks kept (3 or more in a row become 2), at most `max` characters including the note
 * "(+N chars)" that marks a cut.
 */
export function clipMessage(text: unknown, max: number = MESSAGE_CHARS): Clipped {
    const raw = text === null || text === undefined ? '' : String(text);
    const clean = raw.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (clean.length <= max) return { text: clean, cut: 0 };
    // Room for the note: " …(+123456 chars)" is at most 18 characters.
    const keep = Math.max(0, max - 18);
    const head = safeSlice(clean, keep).trimEnd();
    const cut = clean.length - head.length;
    return { text: `${head} ${ELLIPSIS}(+${cut} chars)`, cut };
}

/** Longest name of a person, group or file shown to an agent. */
export const NAME_CHARS = 120;

/** A name written by someone else: one line, at most NAME_CHARS characters, so one huge name cannot eat the result budget. */
export function shortName(text: unknown): string {
    return preview(text, NAME_CHARS);
}

/** Indents every line after the first, so a line of a message can never pass for the start of another message. */
export function indentContinuation(text: string, indent = '    '): string {
    return text.split('\n').map((line, i) => (i === 0 ? line : `${indent}${line}`)).join('\n');
}

/**
 * How much text a result may still add. The tools render item by item and stop when the next item does not fit,
 * then list the cursor of the first item left out.
 */
export class TextBudget {
    private used = 0;

    constructor(readonly limit: number = RESULT_BUDGET_CHARS) {}

    /** Space for text that is always there (header, footer). */
    reserve(chars: number): void {
        this.used += Math.max(0, chars);
    }

    get remaining(): number {
        return this.limit - this.used;
    }

    /** true when `chars` fit (and they are counted). */
    take(chars: number): boolean {
        if (this.used + chars > this.limit) return false;
        this.used += chars;
        return true;
    }
}

/** The line that ends a result that was cut. `hint` says what to do to see the rest. */
export function truncationNote(shown: number, total: number, noun: string, hint: string): string {
    return `(truncated: showing ${shown} of ${total} ${noun} to keep the result short; ${hint})`;
}
