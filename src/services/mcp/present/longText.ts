/**
 * longText.ts: one part of a long text (a contract, a stock list) for a result, and where the next part starts.
 *
 * The text of a result also stands in its JSON data, which is the longer of the two: a line break, a tab or a quote takes two
 * characters there. So a part is measured the way JSON writes it.
 */

export interface TextPart {
    text: string;
    /** Where the next part starts; the length of the text when this one reaches its end. */
    end: number;
}

/** A better place to cut is looked for in the last fifth of a part. */
const KEPT = 0.8;

function jsonLength(code: number): number {
    if (code >= 0x20) return code === 0x22 || code === 0x5c ? 2 : 1;
    return code >= 0x08 && code <= 0x0d && code !== 0x0b ? 2 : 6;
}

const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;

/**
 * The part of `text` that starts at `from` and takes at most `room` characters in JSON. It ends with a line when there is one to end
 * with, else with a word, and at `until` at the latest.
 */
export function textPart(text: string, from: number, room: number, until: number = text.length): TextPart {
    const start = from > 0 && isLowSurrogate(text.charCodeAt(from)) ? from - 1 : from;
    let cut = start;
    for (let used = 0; cut < until; cut++) {
        used += jsonLength(text.charCodeAt(cut));
        if (used > room) break;
    }
    if (cut < until) {
        const soonest = start + Math.floor((cut - start) * KEPT);
        const line = text.lastIndexOf('\n', cut);
        const word = text.lastIndexOf(' ', cut);
        if (line > soonest) cut = line;
        else if (word > soonest) cut = word;
        else if (isLowSurrogate(text.charCodeAt(cut))) cut -= 1;
    }
    let end = cut;
    // Not the tabs a row of a sheet may start with: they are its empty cells
    while (end < text.length && (text[end] === '\n' || (end === cut && text[end] === ' '))) end++;
    return { text: text.slice(start, cut).replace(/\n+$/, ''), end };
}
