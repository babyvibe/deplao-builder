/**
 * snippet.ts: the part of a long message around the words that were searched (search_messages).
 *
 * Vietnamese accents do not matter: "co gai" finds "cô gái", as the database search does. The match is found on a folded
 * copy of the text (searchFold.ts), and the window is cut from the original so the agent reads the real words.
 */
import { foldSearchText } from '../../../shared/chat/searchFold';
import { PREVIEW_CHARS, collapse, preview } from './truncate';

const ELLIPSIS = '\u2026';

/** Folds one character at a time so every folded character keeps the index of the original it came from. */
function foldWithOrigins(text: string): { folded: string; origin: number[] } {
    let folded = '';
    const origin: number[] = [];
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        const piece = ch === ' ' ? ' ' : foldSearchText(ch);
        for (let k = 0; k < piece.length; k++) {
            folded += piece[k];
            origin.push(i);
        }
    }
    return { folded, origin };
}

/** At most `max` characters of `text` (one line), centred on the first word of `query` it contains. */
export function snippetAround(text: unknown, query: string, max: number = PREVIEW_CHARS): string {
    const flat = collapse(text);
    if (flat.length <= max) return flat;

    const words = foldSearchText(query).split(/\s+/).filter(Boolean);
    const { folded, origin } = foldWithOrigins(flat);
    let at = -1;
    for (const word of words) {
        const found = folded.indexOf(word);
        if (found >= 0 && (at === -1 || found < at)) at = found;
    }
    if (at < 0) return preview(flat, max);

    const pos = origin[at];
    let start = Math.max(0, pos - Math.floor(max / 3));
    // Start on a word, not in the middle of one.
    if (start > 0) {
        const space = flat.indexOf(' ', start);
        if (space >= 0 && space - start < 20) start = space + 1;
    }
    const room = max - (start > 0 ? 1 : 0) - 1;
    let end = Math.min(flat.length, start + room);
    const lastCode = flat.charCodeAt(end - 1);
    if (end < flat.length && lastCode >= 0xd800 && lastCode <= 0xdbff) end -= 1;
    let out = flat.slice(start, end).trim();
    if (start > 0) out = `${ELLIPSIS}${out}`;
    if (end < flat.length) out = `${out}${ELLIPSIS}`;
    return out.length <= max ? out : preview(out, max);
}
