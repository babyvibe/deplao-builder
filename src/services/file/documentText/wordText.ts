/**
 * wordText.ts: the text of a Word document, .docx (a zip of XML parts) and the older .doc (a binary file, MS-DOC).
 *
 * Tables keep their rows ("Ao thun | 120.000 | 10"), because a quotation or an order is a table. Lists get a dash, links their
 * address, headers and footers (the letterhead with the name and phone of a company) one line each. Text the writer deleted
 * with tracked changes, hidden text and field codes stay out.
 */
import { DocumentError, type DocumentText } from './types';
import { ZipParts } from './zipParts';
import { decodeText } from './decodeText';
import { attribute, relationships, walkXml } from './xml';

const CELL = ' | ';

/** Lines without spaces at their end, never more than one empty line in a row. */
export function tidyLines(lines: string[]): string {
    return lines.map(line => line.replace(/[ \t\u00a0]+$/, '')).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** False for a header or footer that holds nothing but a page number. */
export function saysSomething(text: string): boolean {
    return /\p{L}{3}/u.test(text.replace(/\b(?:trang|page)\b/gi, ''));
}

/** Check boxes drawn with a symbol font: the only symbols whose meaning a form depends on. */
const CHECKED = new Set(['F0FE', 'F052', 'F0FC', '2612', '2611']);
const UNCHECKED = new Set(['F0A8', 'F06F', 'F0A3', '2610']);

/** Empty cells for a count written in the file, less the ones that are there already. */
function emptyCells(count: string | null, there = 0): string[] {
    return new Array(Math.max(0, Math.min(60, Number(count) || 0) - there)).fill('');
}

/** The text of one part: the body, a header or a footer. */
function partText(xml: string, links: Map<string, { target: string; external: boolean }>): string[] {
    /** Where finished lines go: the body, or the table cell being read. */
    const targets: string[][] = [[]];
    const rows: string[][] = [];
    /** How many columns each open cell takes: a merged one keeps the cells after it in their column. */
    const spans: number[] = [];
    /** A text box sits inside a run of a paragraph and holds paragraphs of its own. */
    const paragraphs: Array<{ text: string; list: boolean }> = [];
    const openLinks: Array<{ url: string; from: number }> = [];
    let skip = 0;
    let properties = 0;
    let hidden = false;
    let inText = false;

    const say = (value: string): void => {
        const paragraph = paragraphs[paragraphs.length - 1];
        if (paragraph && !hidden && skip === 0) paragraph.text += value;
    };

    walkXml(xml, {
        open(name, attributes, prefix) {
            // The same text box again for old versions of Word, and text moved away with tracked changes
            if ((prefix === 'mc' && name === 'Fallback') || name === 'moveFrom') skip++;
            if (skip > 0) return;
            switch (name) {
                case 'p':
                    if (prefix === 'w' || prefix === '') paragraphs.push({ text: '', list: false });
                    break;
                case 'pPr': case 'rPr': properties++; break;
                case 'r': hidden = false; break;
                case 'vanish': if (properties > 0 && !/^(?:0|false|off)$/.test(attribute(attributes, 'w:val') ?? '')) hidden = true; break;
                case 'numId': {
                    const paragraph = paragraphs[paragraphs.length - 1];
                    if (paragraph && attribute(attributes, 'w:val') !== '0') paragraph.list = true;
                    break;
                }
                case 't': inText = true; break;
                case 'tab': case 'ptab': if (properties === 0) say('\t'); break;
                case 'br': case 'cr': if (properties === 0) say('\n'); break;
                case 'noBreakHyphen': say('-'); break;
                case 'sym': {
                    const char = (attribute(attributes, 'w:char') ?? '').toUpperCase();
                    if (CHECKED.has(char)) say('[x]');
                    else if (UNCHECKED.has(char)) say('[ ]');
                    break;
                }
                case 'hyperlink': {
                    const link = links.get(attribute(attributes, 'r:id') ?? '');
                    openLinks.push({ url: link?.external ? link.target : '', from: paragraphs[paragraphs.length - 1]?.text.length ?? 0 });
                    break;
                }
                case 'tr': rows.push([]); break;
                case 'gridBefore': rows[rows.length - 1]?.push(...emptyCells(attribute(attributes, 'w:val'))); break;
                case 'tc': targets.push([]); spans.push(1); break;
                case 'gridSpan': spans[spans.length - 1] = 1 + emptyCells(attribute(attributes, 'w:val'), 1).length; break;
            }
        },
        close(name, prefix) {
            if ((prefix === 'mc' && name === 'Fallback') || name === 'moveFrom') {
                if (skip > 0) skip--;
                return;
            }
            if (skip > 0) return;
            switch (name) {
                case 'p': {
                    if (prefix !== 'w' && prefix !== '') break;
                    const paragraph = paragraphs.pop();
                    if (!paragraph) break;
                    const text = paragraph.list && paragraph.text.trim() ? `- ${paragraph.text}` : paragraph.text;
                    targets[targets.length - 1].push(...text.split('\n'));
                    break;
                }
                case 'pPr': case 'rPr': if (properties > 0) properties--; break;
                case 't': inText = false; break;
                case 'hyperlink': {
                    const link = openLinks.pop();
                    const paragraph = paragraphs[paragraphs.length - 1];
                    if (!link?.url || !paragraph) break;
                    const bare = link.url.replace(/^(?:mailto|tel):/i, '').replace(/\/$/, '');
                    if (!paragraph.text.slice(link.from).includes(bare)) say(` (${link.url})`);
                    break;
                }
                case 'tc': {
                    if (targets.length < 2) break;
                    const cell = targets.pop()!.map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' / ');
                    rows[rows.length - 1]?.push(cell, ...emptyCells(String(spans.pop()), 1));
                    break;
                }
                case 'tr': {
                    const row = rows.pop();
                    // A table inside a cell must not add columns to the row around it
                    if (row?.some(Boolean)) targets[targets.length - 1].push(targets.length > 1 ? row.filter(Boolean).join(' / ') : row.join(CELL));
                    break;
                }
                case 'tbl': targets[targets.length - 1].push(''); break;
            }
        },
        text(value) {
            if (inText) say(value);
        },
    });
    return targets[0];
}

/** The main part of the document: named by the package, "word/document.xml" in nearly every file. */
function mainPart(zip: ZipParts): string {
    for (const { type, target } of relationships(zip.read('_rels/.rels')).values()) {
        const name = target.replace(/^\//, '');
        if (/\/officeDocument$/i.test(type) && zip.has(name)) return name;
    }
    return 'word/document.xml';
}

/** Pictures a client can show, in the order Word numbers them. */
export function wordPictures(zip: ZipParts): string[] {
    const order = (name: string): number => Number(/(\d+)\.\w+$/.exec(name)?.[1] ?? 0);
    return zip.names().filter(name => /^word\/media\/[^/]+\.(?:jpe?g|png|gif|webp)$/i.test(name)).sort((a, b) => order(a) - order(b));
}

export function docxText(zip: ZipParts): DocumentText {
    const main = mainPart(zip);
    const body = zip.read(main);
    if (!body) throw new DocumentError('BROKEN', 'no document part');
    const folder = main.includes('/') ? main.slice(0, main.lastIndexOf('/') + 1) : '';
    const linksOf = (part: string) => relationships(zip.read(`${part.slice(0, part.lastIndexOf('/') + 1)}_rels/${part.slice(part.lastIndexOf('/') + 1)}.rels`));

    // The same header stands in the file up to three times: first page, odd and even pages
    const margins = (kind: 'header' | 'footer'): string[] => {
        const found = zip.names().filter(name => name.startsWith(folder) && new RegExp(`^${kind}\\d*\\.xml$`, 'i').test(name.slice(folder.length))).sort();
        const texts = found.map(name => tidyLines(partText(decodeText(zip.read(name)!), linksOf(name))).replace(/\n+/g, ' / '));
        return [...new Set(texts)].filter(saysSomething);
    };
    const lines = [
        ...margins('header').map(text => `[Header] ${text}`),
        ...partText(decodeText(body), linksOf(main)),
        '',
        ...margins('footer').map(text => `[Footer] ${text}`),
    ];
    const pictures = wordPictures(zip).length;
    return { format: 'word', text: tidyLines(lines), ...(pictures > 0 ? { pictures } : {}), notes: [] };
}

/** A document saved as one XML file (Word 2003 XML, "flat OPC"): the same tags without a zip around them. */
export function wordXmlText(xml: string): DocumentText {
    return { format: 'word', text: tidyLines(partText(xml, new Map())), notes: [] };
}

// ─── .doc (Word 97-2003) ─────────────────────────────────────────────────────
// Offsets as in [MS-DOC]: the FIB at the start of the "WordDocument" stream says where the piece table and the paragraph
// properties are; the piece table says where each stretch of text is and whether it takes one or two bytes per character.

const FIB = { flags: 0x0a, ccpText: 0x4c, fcPlcfBtePapx: 0x102, fcClx: 0x1a2 };
const FLAG_ENCRYPTED = 0x0100;
const FLAG_TABLE_1 = 0x0200;
/** Paragraph properties: "stands in a table" and "this mark ends a table row", the latter also for a table inside a table. */
const SPRM_IN_TABLE = 0x2416;
const SPRM_ROW_END = new Set([0x2417, 0x244c]);

interface Piece { from: number; to: number; at: number; wide: boolean }

/** What the paragraph that ends at a file offset is. The mark of a row looks exactly like the end of an empty cell. */
type TableMarks = Map<number, 'cell' | 'row'>;

function pieceTable(table: Buffer, fc: number, length: number): Piece[] {
    const clx = table.subarray(fc, fc + length);
    let p = 0;
    // Property modifiers come first, each with its length
    while (p + 3 <= clx.length && clx[p] === 0x01) p += 3 + clx.readUInt16LE(p + 1);
    if (p + 5 > clx.length || clx[p] !== 0x02) throw new DocumentError('BROKEN', 'no piece table');
    const plc = clx.subarray(p + 5, p + 5 + clx.readUInt32LE(p + 1));
    const count = Math.floor((plc.length - 4) / 12);
    const pieces: Piece[] = [];
    for (let i = 0; i < count; i++) {
        const packed = plc.readUInt32LE((count + 1) * 4 + i * 8 + 2);
        const wide = (packed & 0x40000000) === 0;
        const at = packed & 0x3fffffff;
        pieces.push({ from: plc.readUInt32LE(i * 4), to: plc.readUInt32LE(i * 4 + 4), at: wide ? at : at >>> 1, wide });
    }
    return pieces;
}

/** How many bytes the operand of one property takes, its length byte included. */
function operandSize(sprm: number, bytes: Buffer, at: number): number {
    const kind = sprm >>> 13;
    if (kind === 0 || kind === 1) return 1;
    if (kind === 2 || kind === 4 || kind === 5) return 2;
    if (kind === 3) return 4;
    if (kind === 7) return 3;
    if (sprm === 0xd608) return at + 2 <= bytes.length ? bytes.readUInt16LE(at) + 1 : bytes.length;
    return 1 + (bytes[at] ?? 0);
}

/** The paragraphs that stand in a table, by the file offset just after their mark. */
function tableMarks(stream: Buffer, table: Buffer): TableMarks {
    const marks: TableMarks = new Map();
    const plc = table.subarray(stream.readUInt32LE(FIB.fcPlcfBtePapx), stream.readUInt32LE(FIB.fcPlcfBtePapx) + stream.readUInt32LE(FIB.fcPlcfBtePapx + 4));
    const count = Math.floor((plc.length - 4) / 8);
    for (let i = 0; i < count; i++) {
        const at = (plc.readUInt32LE((count + 1) * 4 + i * 4) & 0x3fffff) * 512;
        const page = stream.subarray(at, at + 512);
        if (page.length < 512) continue;
        const paragraphs = page[511];
        if ((paragraphs + 1) * 4 + paragraphs * 13 > 511) continue;
        for (let n = 0; n < paragraphs; n++) {
            let p = page[(paragraphs + 1) * 4 + n * 13] * 2;
            if (p === 0) continue;
            const size = page[p] !== 0 ? page[p] * 2 - 1 : page[p + 1] * 2;
            p += page[p] !== 0 ? 1 : 2;
            const end = Math.min(511, p + size);
            const after = page.readUInt32LE((n + 1) * 4);
            // Two bytes for the style, then the properties
            for (p += 2; p + 2 < end;) {
                const sprm = page.readUInt16LE(p);
                p += 2;
                if (page[p] === 1 && SPRM_ROW_END.has(sprm)) marks.set(after, 'row');
                else if (page[p] === 1 && sprm === SPRM_IN_TABLE && !marks.has(after)) marks.set(after, 'cell');
                p += operandSize(sprm, page, p);
            }
        }
    }
    return marks;
}

/** Text of the binary format with its marks: 13 = paragraph, 7 = cell or row, 19 … 20 … 21 = field code … its result … end. */
export function readableText(raw: string, markAt: (index: number) => 'cell' | 'row' | undefined): string {
    const lines: string[] = [];
    let line = '';
    /** The finished cells of the row being read, and the finished paragraphs of the cell after them. */
    let cells: string[] = [];
    let cell: string[] = [];
    /** One entry per open field: true while its code is being read. */
    const fields: boolean[] = [];
    for (let i = 0; i < raw.length; i++) {
        const code = raw.charCodeAt(i);
        if (code === 19) { fields.push(true); continue; }
        if (code === 20) { if (fields.length > 0) fields[fields.length - 1] = false; continue; }
        if (code === 21) { fields.pop(); continue; }
        if (fields.includes(true)) continue;
        if (code === 7) {
            if (markAt(i) === 'row') {
                if (cells.some(Boolean)) lines.push(cells.join(CELL));
                cells = [];
            } else {
                cells.push([...cell, line].map(part => part.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' / '));
            }
            cell = [];
            line = '';
            continue;
        }
        if (code === 13 || code === 11 || code === 12) {
            (cells.length > 0 || cell.length > 0 || markAt(i) ? cell : lines).push(line);
            line = '';
            continue;
        }
        if (code === 30) { line += '-'; continue; }
        if (code === 9 || code >= 32) line += raw[i];
    }
    if (cells.length > 0) lines.push(cells.join(CELL));
    lines.push(...cell, line);
    return tidyLines(lines);
}

/** `cfb` is the opened OLE container: gives a stream by name. */
export function docText(stream: (name: string) => Buffer | null): DocumentText {
    const main = stream('WordDocument');
    if (!main || main.length < 0x1aa || main.readUInt16LE(0) !== 0xa5ec) throw new DocumentError('BROKEN', 'no Word document');
    // Before Word 97 the text is laid out differently
    if (main.readUInt16LE(2) < 0x00c0) throw new DocumentError('UNSUPPORTED', 'older than Word 97');
    const flags = main.readUInt16LE(FIB.flags);
    if (flags & FLAG_ENCRYPTED) throw new DocumentError('PASSWORD');
    const table = stream(flags & FLAG_TABLE_1 ? '1Table' : '0Table');
    if (!table) throw new DocumentError('BROKEN', 'no table stream');

    const marks = tableMarks(main, table);
    // The body comes first, then footnotes, headers, comments and endnotes; text boxes are the sixth stretch
    const counts = [0, 4, 8, 16, 20, 24].map(offset => main.readUInt32LE(FIB.ccpText + offset));
    const total = counts.reduce((sum, count) => sum + count, 0);
    const latin = new TextDecoder('windows-1252');
    const chunks: string[] = [];
    const offsets: Array<{ from: number; at: number; wide: boolean }> = [];
    let length = 0;
    for (const piece of pieceTable(table, main.readUInt32LE(FIB.fcClx), main.readUInt32LE(FIB.fcClx + 4))) {
        const size = Math.max(0, Math.min(piece.to, total) - piece.from);
        if (piece.from !== length || size === 0) continue;
        const bytes = main.subarray(piece.at, piece.at + size * (piece.wide ? 2 : 1));
        const text = piece.wide ? bytes.toString('utf16le') : latin.decode(bytes);
        chunks.push(text);
        offsets.push({ from: length, at: piece.at, wide: piece.wide });
        length += text.length;
    }
    const all = chunks.join('');
    const markAt = (index: number): 'cell' | 'row' | undefined => {
        let low = 0;
        let high = offsets.length - 1;
        while (low < high) {
            const middle = (low + high + 1) >> 1;
            if (offsets[middle].from <= index) low = middle; else high = middle - 1;
        }
        const piece = offsets[low];
        return piece ? marks.get(piece.at + (index - piece.from + 1) * (piece.wide ? 2 : 1)) : undefined;
    };
    const stretch = (from: number, count: number): string => (count > 0 ? readableText(all.slice(from, from + count), index => markAt(from + index)) : '');
    const margins = [...new Set(stretch(counts[0] + counts[1], counts[2]).split('\n'))].filter(saysSomething);
    const text = [
        ...(margins.length > 0 ? [`[Header and footer] ${margins.join(' / ')}`] : []),
        stretch(0, counts[0]), stretch(total - counts[5], counts[5]),
    ];
    return { format: 'word', text: text.filter(Boolean).join('\n\n'), notes: [] };
}
