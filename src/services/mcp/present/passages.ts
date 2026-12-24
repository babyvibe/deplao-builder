/**
 * passages.ts: the parts of a long text (a knowledge file, a document) that talk about something, in the order of the text.
 *
 * Works like a search with context: the lines that hold the longest run of the words asked for, each with the line before and what
 * follows, so "đổi trả" gives the paragraph under the heading ĐỔI TRẢ. Accents and capitals do not matter. A run is at least two
 * whole syllables: most Vietnamese words are two, and one alone ("hành" of "bảo hành") is in half the lines of any text.
 */
import { foldSearchText } from '../../../shared/chat/searchFold';
import { snippetAround } from './snippet';

export const PASSAGE_CHARS = 700;
const GAP = '\n[...]\n';

/** " doi tra trong 7 ngay ": folded, one space around every word, so a word only matches a whole word. */
const spaced = (text: string): string => ` ${foldSearchText(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;

/** Words of `words` found next to each other in the line, at most all of them; 0 when fewer than `least`. */
function longestRun(line: string, words: readonly string[], least: number): number {
    for (let length = words.length; length >= least; length--) {
        for (let start = 0; start + length <= words.length; start++) {
            if (line.includes(` ${words.slice(start, start + length).join(' ')} `)) return length;
        }
    }
    return 0;
}

export function passagesAbout(text: string, query: string, max: number): string {
    const words = spaced(query).split(' ').filter(Boolean);
    if (words.length === 0) return '';
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    const scores = lines.map(line => longestRun(spaced(line), words, Math.min(2, words.length)));
    const best = scores.reduce((top, score) => Math.max(top, score), 0);
    if (best === 0) return '';

    const out: string[] = [];
    let used = 0;
    let next = 0;
    for (let i = 0; i < lines.length; i++) {
        if (scores[i] < best || i < next) continue;
        let start = i;
        while (start > next && !lines[start - 1].trim()) start -= 1;
        if (start > next) start -= 1;
        const part: string[] = [];
        let length = 0;
        for (next = start; next < lines.length && (next <= i || length < PASSAGE_CHARS); next++) {
            // One endless line (a table without line breaks, a pasted page): only the words around the match
            const line = lines[next].length > PASSAGE_CHARS ? snippetAround(lines[next], query, PASSAGE_CHARS) : lines[next].trimEnd();
            part.push(line);
            length += line.length + 1;
        }
        const passage = part.join('\n').replace(/\n{3,}/g, '\n\n').trim();
        if (used + passage.length > max && out.length > 0) break;
        out.push(passage.slice(0, max));
        used += passage.length + GAP.length;
    }
    return out.join(GAP);
}
