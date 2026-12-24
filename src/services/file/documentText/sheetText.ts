/**
 * sheetText.ts: a spreadsheet as text, one line per row with tabs between the cells, each value as Excel shows it.
 *
 * SheetJS reads the formats (.xlsx, .xlsm, .xlsb, .xls, .ods and the XML of Excel 2003). It never unpacks a zip here: it gets the few parts it needs,
 * already unpacked with a limit by ZipParts, in a zip without compression. Pictures, charts and pivot caches are left behind.
 *
 * What is hidden in Excel is left out too: whoever sends or keeps a price list hides the column with the purchase prices and forgets
 * that it is there. The library does not tell what is hidden in an .ods file, nor the rows that LibreOffice hid in an .xlsx.
 */
import { DocumentError, MAX_SHEETS, MAX_SHEET_COLUMNS, MAX_SHEET_ROWS, MAX_TEXT_CHARS, type DocumentText, type MissingText } from './types';
import type { ZipParts } from './zipParts';

/** What the library opens. It gives up on the whole workbook when a part that the workbook lists (styles, metadata, persons) is not there. */
const PARTS = new RegExp([
    '\\[Content_Types\\]\\.xml', '_rels/\\.rels',
    'xl/(?!calcChain|comments|connections|vba)[^/]+\\.(?:xml|bin)', 'xl/(?:theme|persons|worksheets)/[^/]+\\.(?:xml|bin)', 'xl/(?:worksheets/)?_rels/[^/]+\\.rels',
    'mimetype', 'META-INF/manifest\\.xml', '(?:content|styles|meta)\\.xml',
].map(part => `^${part}$`).join('|'), 'i');

/** Loaded on first use: only a spreadsheet needs it. */
function sheetJs(): any {
    return require('xlsx');
}

/** OLE container (.xls, .doc, a protected .xlsx): gives a stream by name, null when there is none. */
export function openContainer(bytes: Buffer): (name: string) => Buffer | null {
    const { CFB } = sheetJs();
    let container: any;
    try {
        container = CFB.read(bytes, { type: 'buffer' });
    } catch {
        throw new DocumentError('BROKEN', 'broken container');
    }
    return name => {
        // From the root: a workbook can carry a Word document inside, with streams of the same names
        const found = CFB.find(container, `/${name}`);
        return found?.content ? Buffer.from(found.content) : null;
    };
}

export function isSpreadsheetZip(zip: ZipParts): boolean {
    if (zip.has('xl/workbook.xml') || zip.has('xl/workbook.bin')) return true;
    return zip.has('content.xml') && zip.has('mimetype') && /opendocument\.spreadsheet/.test(zip.read('mimetype')!.toString('latin1'));
}

/** The parts of the workbook in a zip that holds them as they are. */
function repack(zip: ZipParts): Buffer {
    const { CFB } = sheetJs();
    const box = CFB.utils.cfb_new();
    for (const name of zip.names().filter(part => PARTS.test(part))) CFB.utils.cfb_add(box, `/${name}`, zip.read(name), { unsafe: true });
    return CFB.write(box, { type: 'buffer', fileType: 'zip', compression: false });
}

/** A cell as Excel shows it. */
function cellText(cell: any, format: (pattern: string, value: number) => string): string {
    // Empty, or a formula of a file that no spreadsheet program ever calculated
    if (cell.t === 'z') return cell.f ? `=${cell.f}` : '';
    let text = cell.w !== undefined ? String(cell.w) : cell.v !== undefined && cell.v !== null ? String(cell.v) : '';
    if (cell.t === 'n' && typeof cell.v === 'number') {
        // Codes and account numbers of 12 digits and more: "8.93456E+12" is how a narrow column shows them, not what they are
        if (/^-?\d(?:\.\d+)?E\+\d+$/i.test(text) && Number.isSafeInteger(cell.v)) text = String(cell.v);
        // The built-in date formats follow the language of the computer; the library prints them the American way
        else if (cell.z === 'm/d/yy h:mm') text = format('dd/mm/yyyy hh:mm', cell.v);
        else if (cell.z === 'm/d/yy') text = format('dd/mm/yyyy', cell.v);
    }
    text = text.replace(/\s+/g, ' ').trim();
    const link = typeof cell.l?.Target === 'string' && /^https?:\/\//i.test(cell.l.Target) ? cell.l.Target : '';
    return link && !text.includes(link.replace(/\/$/, '')) ? `${text} (${link})`.trim() : text;
}

/** What is hidden of one sheet, for the notes: "columns C, F and 12 rows of sheet 1". */
function hiddenParts(sheet: number, columns: string[], rows: number): string {
    const shown = columns.length > 10 ? `${columns.slice(0, 10).join(', ')} and ${columns.length - 10} more` : columns.join(', ');
    return `${[
        columns.length > 0 ? `column${columns.length === 1 ? '' : 's'} ${shown}` : '',
        rows > 0 ? `${rows} row${rows === 1 ? '' : 's'}` : '',
    ].filter(Boolean).join(' and ')} of sheet ${sheet}`;
}

export function sheetText(source: Buffer | ZipParts): DocumentText {
    const XLSX = sheetJs();
    let book: any;
    try {
        book = XLSX.read(Buffer.isBuffer(source) ? source : repack(source), {
            type: 'buffer', cellNF: true, cellHTML: false, sheetStubs: true, sheetRows: MAX_SHEET_ROWS + 1, dateNF: 'dd/mm/yyyy',
            // The only way to be told which columns and rows are hidden
            cellStyles: true,
        });
    } catch (err: any) {
        if (err instanceof DocumentError) throw err;
        if (/password|encrypt/i.test(String(err?.message))) throw new DocumentError('PASSWORD');
        throw new DocumentError('BROKEN', 'broken workbook');
    }

    const notes: string[] = [];
    const missing: MissingText = {};
    const hidden: string[] = [];
    const sheets: NonNullable<DocumentText['sheets']> = [];
    const blocks: string[] = [];
    let left = MAX_TEXT_CHARS;
    let start = 0;
    let separators = false;
    const format = (pattern: string, value: number): string => XLSX.SSF.format(pattern, value, { date1904: !!book.Workbook?.WBProps?.date1904 });
    const names: string[] = Array.isArray(book.SheetNames) ? book.SheetNames : [];
    // The library takes nonsense for a workbook without any sheet: there is no such thing
    if (names.length === 0) throw new DocumentError('BROKEN', 'no sheets');
    names.slice(0, MAX_SHEETS).forEach((name, position) => {
        const sheet = book.Sheets?.[name];
        if (!sheet?.['!ref']) return;
        if (left <= 0) {
            missing.rest = true;
            return;
        }
        const sheetHidden = Number(book.Workbook?.Sheets?.[position]?.Hidden) > 0;
        const rowHidden = (r: number): boolean => !!sheet['!rows']?.[r]?.hidden;
        const columnHidden = (c: number): boolean => !!sheet['!cols']?.[c]?.hidden;
        const hiddenRows = new Set<number>();
        const hiddenColumns = new Set<number>();
        const rows = new Map<number, Map<number, string>>();
        let first = Infinity;
        let last = 0;
        for (const key of Object.keys(sheet)) {
            if (key[0] === '!') continue;
            const text = cellText(sheet[key], format);
            if (!text) continue;
            if (sheetHidden) {
                hidden.push(`sheet ${position + 1}`);
                return;
            }
            const { r, c } = XLSX.utils.decode_cell(key);
            if (columnHidden(c) || rowHidden(r)) {
                if (columnHidden(c)) hiddenColumns.add(c);
                else hiddenRows.add(r);
                continue;
            }
            if (r >= MAX_SHEET_ROWS || c >= MAX_SHEET_COLUMNS) {
                missing.rest = true;
                continue;
            }
            separators = separators || (sheet[key].t === 'n' && /\d[.,]\d/.test(text));
            if (!rows.has(r)) rows.set(r, new Map());
            rows.get(r)!.set(c, text);
            first = Math.min(first, c);
            last = Math.max(last, c);
        }
        if (hiddenColumns.size + hiddenRows.size > 0) {
            hidden.push(hiddenParts(position + 1, [...hiddenColumns].sort((a, b) => a - b).map(c => XLSX.utils.encode_col(c)), hiddenRows.size));
        }
        if (rows.size === 0) return;
        const shown = Array.from({ length: last - first + 1 }, (_, i) => first + i).filter(c => !columnHidden(c));

        const lines: string[] = [];
        let previous = -1;
        for (const r of [...rows.keys()].sort((a, b) => a - b)) {
            if (left <= 0) {
                missing.rest = true;
                notes.push(`Sheet ${position + 1}: too long, only its beginning was read.`);
                break;
            }
            // Empty rows only separate blocks: one line says that. Hidden ones do not separate anything
            let gap = previous + 1;
            while (gap < r && rowHidden(gap)) gap++;
            if (previous >= 0 && gap < r) lines.push('');
            previous = r;
            const cells = rows.get(r)!;
            const end = Math.max(...cells.keys());
            lines.push(shown.filter(c => c <= end).map(c => cells.get(c) ?? '').join('\t'));
            left -= lines[lines.length - 1].length + 1;
        }
        const columns = shown.length;
        const range = XLSX.utils.decode_range(sheet['!fullref'] ?? sheet['!ref']).e;
        if (range.r >= MAX_SHEET_ROWS) notes.push(`Sheet ${position + 1}: only the first ${MAX_SHEET_ROWS} rows were read (it may go on to row ${range.r + 1}).`);
        if (range.c >= MAX_SHEET_COLUMNS) notes.push(`Sheet ${position + 1}: only the first ${MAX_SHEET_COLUMNS} columns were read.`);
        sheets.push({ number: position + 1, name, rows: rows.size, columns, start });
        const title = `[Sheet ${position + 1}: ${name.replace(/\s+/g, ' ')}]`;
        blocks.push([`${title} ${rows.size} row${rows.size === 1 ? '' : 's'} x ${columns} column${columns === 1 ? '' : 's'}`, ...lines].join('\n'));
        start += blocks[blocks.length - 1].length + 2;
    });
    if (separators) notes.push('Numbers have a comma for thousands and a dot for decimals (1,500.5), except the ones somebody typed as text.');
    if (names.length > MAX_SHEETS) {
        missing.rest = true;
        notes.push(`Only the first ${MAX_SHEETS} of ${names.length} sheets were read.`);
    }
    if (hidden.length > 0) {
        missing.hidden = true;
        notes.push(`Hidden in Excel, so left out here: ${hidden.join('; ')}.`);
    }
    return { format: 'excel', text: blocks.join('\n\n'), sheets, ...(Object.keys(missing).length > 0 ? { missing } : {}), notes };
}
