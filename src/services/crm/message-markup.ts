// Parser for BBCode-style markup → zca-js formatting (styles) for Zalo messages.
//
// Because {name} is replaced at send time (each contact's name is longer or shorter), styles CANNOT be
// stored by absolute offset. Instead, the inline tags are kept in the text and parsed AFTER
// the substitution is done → the offsets always match the real text being sent.

/** Map of tags → zca-js TextStyle codes (dist/apis/sendMessage: enum TextStyle). */
export const TAG_TO_STYLE: Record<string, string> = {
    b: 'b',            // Bold
    i: 'i',            // Italic
    u: 'u',            // Underline
    s: 's',            // StrikeThrough
    red: 'c_db342e',   // Red
    orange: 'c_f27806',// Orange
    yellow: 'c_f7b503',// Yellow
    green: 'c_15a85f', // Green
    big: 'f_18',       // Big
    small: 'f_13',     // Small
};

export interface MarkupStyle {
    start: number;
    len: number;
    st: string;
}

export interface ParsedMarkup {
    text: string;
    styles: MarkupStyle[];
}

const TAG_RE = /\[(\/?)([a-z]+)\]/gi;

/**
 * Splits markup tags out of the text and builds the style list by offset on the clean text.
 * - Nested tags are OK (several styles on the same range; zca-js accepts them).
 * - Unknown tags / tags without a matching open-close pair → kept as plain text (no crash).
 */
export function parseMarkup(raw: string): ParsedMarkup {
    if (!raw) return { text: '', styles: [] };

    const styles: MarkupStyle[] = [];
    const openStack: { tag: string; start: number }[] = [];
    let text = '';
    let lastIndex = 0;
    let m: RegExpExecArray | null;

    TAG_RE.lastIndex = 0;
    while ((m = TAG_RE.exec(raw)) !== null) {
        const isClose = m[1] === '/';
        const tag = m[2].toLowerCase();

        // A tag not in the table → treated as plain text and skipped (kept as a literal).
        if (!(tag in TAG_TO_STYLE)) continue;

        // Append the text before the tag to the clean output.
        text += raw.slice(lastIndex, m.index);
        lastIndex = TAG_RE.lastIndex;

        if (!isClose) {
            openStack.push({ tag, start: text.length });
        } else {
            // Find the nearest open tag of the same type (LIFO).
            let found = -1;
            for (let i = openStack.length - 1; i >= 0; i--) {
                if (openStack[i].tag === tag) { found = i; break; }
            }
            if (found === -1) continue; // close tag without an open tag → skip
            const open = openStack.splice(found, 1)[0];
            const len = text.length - open.start;
            if (len > 0) styles.push({ start: open.start, len, st: TAG_TO_STYLE[tag] });
        }
    }
    text += raw.slice(lastIndex);

    return { text, styles };
}

/** Inverse of TAG_TO_STYLE: zca-js style code → markup tag. */
export const STYLE_TO_TAG: Record<string, string> = Object.fromEntries(
    Object.entries(TAG_TO_STYLE).map(([tag, st]) => [st, tag]),
);

/** Canonical order in which tags are opened when several start at the same character. */
export const MARKUP_STYLE_ORDER: readonly string[] = Object.values(TAG_TO_STYLE);

/** Per-UTF-16-unit style sets; a low surrogate always shares its high surrogate's set. */
export function markupCharStyles(m: ParsedMarkup): Set<string>[] {
    const n = m.text.length;
    const sets: Set<string>[] = Array.from({ length: n }, () => new Set<string>());
    for (const s of m.styles) {
        if (!(s.st in STYLE_TO_TAG)) continue;
        const from = Math.max(0, s.start);
        const to = Math.min(n, s.start + s.len);
        for (let i = from; i < to; i++) sets[i].add(s.st);
    }
    for (let i = 1; i < n; i++) {
        const c = m.text.charCodeAt(i);
        const prev = m.text.charCodeAt(i - 1);
        if (c >= 0xdc00 && c <= 0xdfff && prev >= 0xd800 && prev <= 0xdbff) sets[i] = new Set(sets[i - 1]);
    }
    return sets;
}

/**
 * Inverse of parseMarkup: builds the tag string from clean text + styles.
 * Runs of characters with the same style set share one pair of tags; tags are always properly
 * nested (closed in reverse order of opening). Unknown style codes are dropped.
 * Limitation: there is no escape syntax, so literal "[b]" text in `text` reads back as a tag.
 */
export function serializeMarkup(m: ParsedMarkup): string {
    const text = m.text || '';
    if (!text) return '';
    const sets = markupCharStyles({ text, styles: m.styles || [] });
    const stack: string[] = [];
    let out = '';
    let i = 0;
    while (i < text.length) {
        const cur = sets[i];
        let j = i + 1;
        while (j < text.length && sameSet(sets[j], cur)) j++;
        // Keep the longest prefix of open tags still active, close the rest (innermost first).
        let keep = 0;
        while (keep < stack.length && cur.has(stack[keep])) keep++;
        while (stack.length > keep) out += `[/${STYLE_TO_TAG[stack.pop() as string]}]`;
        for (const st of MARKUP_STYLE_ORDER) {
            if (cur.has(st) && !stack.includes(st)) {
                stack.push(st);
                out += `[${STYLE_TO_TAG[st]}]`;
            }
        }
        out += text.slice(i, j);
        i = j;
    }
    while (stack.length) out += `[/${STYLE_TO_TAG[stack.pop() as string]}]`;
    return out;
}

function sameSet(a: Set<string>, b: Set<string>): boolean {
    if (a.size !== b.size) return false;
    for (const x of a) if (!b.has(x)) return false;
    return true;
}
