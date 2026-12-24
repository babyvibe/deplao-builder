/**
 * rtfText.ts: the text of an RTF file. Older report programs save "Word" files this way, nearly always under the name .doc.
 *
 * RTF is a text of control words (\par, \cell) in nested groups. It becomes the same stream of characters and table marks that
 * the binary .doc format holds, and readableText() does the rest.
 */
import type { DocumentText } from './types';
import { readableText, saysSomething } from './wordText';

/** Groups that hold something else than text of the document. */
const SKIPPED = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'fldinst', 'nonesttables', 'shprslt', 'footnote', 'annotation',
    'filetbl', 'revtbl', 'listtable', 'listoverridetable', 'pntext', 'pntxta', 'pntxtb', 'tc', 'xe', 'bkmkstart', 'bkmkend', 'nesttableprops']);
const SYMBOLS: Record<string, string> = {
    par: '\r', sect: '\r', page: '\r', line: '\v', tab: '\t', emdash: '\u2014', endash: '\u2013', bullet: '\u2022', lquote: '\u2018', rquote: '\u2019',
    ldblquote: '\u201c', rdblquote: '\u201d', emspace: ' ', enspace: ' ', '~': ' ', _: '-', '{': '{', '}': '}', '\\': '\\', '\n': '\r', '\r': '\r',
};
/** Character set of a font → its code page. */
const CHARSETS: Record<number, string> = { 128: 'shift_jis', 129: 'euc-kr', 134: 'gbk', 136: 'big5', 163: 'windows-1258', 204: 'windows-1251', 222: 'windows-874', 238: 'windows-1250' };

function decode(codePage: string, letters: number[]): string {
    const bytes = Uint8Array.from(letters);
    // The file names the code page: it can be one that nobody knows
    try { return new TextDecoder(codePage).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
}

interface Group { skip: boolean; hidden: boolean; margin: boolean; uc: number; font: number }

export function rtfText(bytes: Buffer): DocumentText {
    const source = bytes.toString('latin1');
    let body = '';
    let margins = '';
    /** Where paragraphs and rows of a table end in `body`. */
    const marks = new Map<number, 'cell' | 'row'>();
    const fonts = new Map<number, string>();
    let codePage = 'windows-1252';
    let inTable = false;
    let inFonts = 0;
    let group: Group = { skip: false, hidden: false, margin: false, uc: 1, font: 0 };
    const outer: Group[] = [];
    /** Letters of the code page wait for the next ones: a Vietnamese letter can take two. */
    let waiting: number[] = [];
    /** What stands behind a Unicode character for programs that do not know it. */
    let replaced = 0;

    const put = (value: string): void => {
        if (group.skip || group.hidden) return;
        if (group.margin) margins += value; else body += value;
    };
    const flush = (): void => {
        if (waiting.length === 0) return;
        put(decode(fonts.get(group.font) ?? codePage, waiting));
        waiting = [];
    };
    const mark = (value: string, kind: 'cell' | 'row'): void => {
        if (group.skip || group.margin) return;
        marks.set(body.length, kind);
        body += value;
    };

    const token = /\\(?:([a-z]+)(-?\d{1,10})? ?|'([0-9a-f]{2})|([^a-z]))|([{}])|([^\\{}\r\n]+)/gi;
    for (let found = token.exec(source); found; found = token.exec(source)) {
        const [, word, digits, hex, symbol, brace, plain] = found;
        if (hex !== undefined) {
            if (replaced > 0) replaced--; else waiting.push(parseInt(hex, 16));
            continue;
        }
        flush();
        if (plain !== undefined) {
            const text = plain.slice(replaced);
            replaced = Math.max(0, replaced - plain.length);
            put(text);
        } else if (brace === '{') {
            outer.push(group);
            group = { ...group };
            replaced = 0;
        } else if (brace === '}') {
            group = outer.pop() ?? group;
            if (inFonts > outer.length) inFonts = 0;
            replaced = 0;
        } else if (symbol !== undefined) {
            // "{\*\name": a kind of group that programs may not know
            if (symbol === '*') group.skip = true;
            else if (replaced > 0) replaced--;
            else put(SYMBOLS[symbol] ?? '');
        } else {
            const value = digits === undefined ? undefined : Number(digits);
            if (word === 'fonttbl') inFonts = outer.length;
            if (SKIPPED.has(word)) { group.skip = true; continue; }
            if (/^(?:header|footer)[lrf]?$/.test(word)) { group.margin = true; continue; }
            switch (word) {
                // The text of a text box stands inside a group that starts with \*
                case 'shptxt': group.skip = false; put('\r'); break;
                case 'ansicpg': if (value && value !== 1252) codePage = `windows-${value}`; break;
                case 'f': group.font = value ?? 0; break;
                case 'fcharset': if (inFonts > 0 && CHARSETS[value ?? 0]) fonts.set(group.font, CHARSETS[value!]); break;
                case 'uc': group.uc = value ?? 1; break;
                case 'u': put(String.fromCharCode((value ?? 0) & 0xffff)); replaced = group.uc; break;
                case 'v': case 'deleted': group.hidden = value !== 0; break;
                case 'plain': group.hidden = false; break;
                case 'pard': inTable = false; break;
                case 'intbl': inTable = true; break;
                case 'cell': mark('\u0007', 'cell'); break;
                case 'row': mark('\u0007', 'row'); break;
                case 'nestcell': mark('\r', 'cell'); break;
                case 'bin': token.lastIndex += Math.max(0, value ?? 0); break;
                case 'par': if (inTable) { mark('\r', 'cell'); break; } // falls through
                default: if (SYMBOLS[word]) put(SYMBOLS[word]);
            }
        }
    }
    flush();
    const around = [...new Set(readableText(margins, () => undefined).split('\n'))].filter(saysSomething);
    const text = [
        ...(around.length > 0 ? [`[Header and footer] ${around.join(' / ')}`] : []),
        readableText(body, index => marks.get(index)),
    ];
    return { format: 'word', text: text.filter(Boolean).join('\n\n').normalize('NFC'), notes: [] };
}
