/** pdfText.ts: the text of a PDF. Its layout comes from pdfLayout.ts, the pages of a scan from pdfPictures.ts. */
import { combine, openPdf, walkOperations, type Matrix } from './pdfFile';
import { hasColumns, pageLines, type Ruling, type TextItem } from './pdfLayout';
import { MAX_PDF_PAGES, MAX_TEXT_CHARS, type DocumentText, type MissingText } from './types';
import { tidyLines } from './wordText';

/** Fewer letters and digits than this on a page: whatever is on it, it is not in the text. */
const MIN_PAGE_LETTERS = 3;
/** Up to here a page that is mostly a photo is a scan all the same: scanning apps put their name on every page. */
const SHORT_PAGE_LETTERS = 100;
/** Part of the page that pictures cover: from here on they are what the page is about, below the other one there are none. */
const PHOTO_SHARE = 0.3;
const PICTURE_SHARE = 0.01;
/** A page without text that draws at least this many shapes says something with them: often letters turned into shapes. */
const DRAWING_SHAPES = 10;
/** Straight lines looked at on one page: a drawing has far more than any table. */
const MAX_RULINGS = 20_000;
/** After this long the rest of the document is read without looking at the lines of its tables. */
const RULINGS_MS = 12_000;

/** The straight lines drawn on a page: borders of tables come as lines, as thin boxes or as the edges of coloured ones. */
async function pageRulings(page: any, OPS: any): Promise<Ruling[]> {
    const rulings: Ruling[] = [];
    walkOperations(await page.getOperatorList(), OPS, [1, 0, 0, 1, 0, 0], (operation, args, place) => {
        const path = operation === OPS.constructPath && args[0] !== OPS.endPath ? args[1]?.[0] : null;
        if (!path || rulings.length > MAX_RULINGS) return;
        const at = (p: number): [number, number] => combine(place, [1, 0, 0, 1, path[p], path[p + 1]] as Matrix).slice(4) as [number, number];
        let first: [number, number] = [0, 0];
        let current = first;
        const lineTo = (next: [number, number]): void => {
            rulings.push([...current, ...next]);
            current = next;
        };
        // PDF.js: 0 move, 1 line, 2 and 3 curves, 4 back to the start
        for (let p = 0; p < path.length;) {
            switch (path[p]) {
                case 0: first = at(p + 1); current = first; p += 3; break;
                case 1: lineTo(at(p + 1)); p += 3; break;
                case 2: current = at(p + 5); p += 7; break;
                case 3: current = at(p + 3); p += 5; break;
                case 4: lineTo(first); p += 1; break;
                default: return;
            }
        }
    });
    return rulings;
}

async function pageText(page: any, OPS: any, withRulings: boolean): Promise<string> {
    const items: TextItem[] = (await page.getTextContent()).items;
    const rulings = withRulings && hasColumns(items) ? await pageRulings(page, OPS).catch(() => []) : [];
    return tidyLines(pageLines(items, rulings)).normalize('NFC');
}

/**
 * How much of a page its pictures cover, and how many shapes it draws. The pictures themselves are left out here (openPdf), but not
 * the matrix in front of each: it stretches a square of 1 x 1 to the size of the picture. Letters and lines never have one that big.
 */
async function lookAt(page: any, OPS: any): Promise<{ pictures: number; shapes: number }> {
    let area = 0;
    let shapes = 0;
    walkOperations(await page.getOperatorList(), OPS, [1, 0, 0, 1, 0, 0], (operation, args, [a, b, c, d]) => {
        if (operation === OPS.transform) area += Math.abs(a * d - b * c);
        else if (operation === OPS.constructPath && args[0] !== OPS.endPath) shapes++;
    });
    const { width, height } = page.getViewport({ scale: 1 });
    return { pictures: area / Math.max(1, width * height), shapes };
}

/** Filled-in fields are not part of the text of a page. */
async function formValues(unpdf: any, pdf: any): Promise<string[]> {
    try {
        const fields: Array<{ name: string; value: unknown }> = await unpdf.extractFormFields(pdf);
        return fields
            .filter(field => (typeof field.value === 'string' || typeof field.value === 'number') && !/^(?:|off)$/i.test(String(field.value).trim()))
            .map(field => `${field.name}: ${String(field.value).replace(/\s+/g, ' ').trim()}`);
    } catch {
        return [];
    }
}

export async function pdfText(bytes: Uint8Array): Promise<DocumentText> {
    const { pdf, unpdf, OPS } = await openPdf(bytes, 1);
    const started = Date.now();
    const pages: number = pdf.numPages;
    const notes: string[] = [];
    const pageStarts: number[] = [];
    const scannedPages: number[] = [];
    const drawings: number[] = [];
    const damaged: number[] = [];
    let text = '';
    let strange = 0;
    let read = 0;
    for (let number = 1; number <= Math.min(pages, MAX_PDF_PAGES) && text.length < MAX_TEXT_CHARS; number++) {
        let body = '';
        let what = '';
        const inTime = Date.now() - started < RULINGS_MS;
        try {
            const page = await pdf.getPage(number);
            body = await pageText(page, OPS, inTime);
            const letters = body.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
            if (letters < SHORT_PAGE_LETTERS) {
                // Without a look at it, a page without text is taken for a scan: nearly all are
                const { pictures, shapes } = inTime ? await lookAt(page, OPS) : { pictures: letters < MIN_PAGE_LETTERS ? 1 : 0, shapes: 0 };
                if (pictures > (letters < MIN_PAGE_LETTERS ? PICTURE_SHARE : PHOTO_SHARE)) {
                    scannedPages.push(number);
                    what = ' (a scan or a picture)';
                } else if (letters < MIN_PAGE_LETTERS) {
                    if (shapes >= DRAWING_SHAPES) drawings.push(number);
                    what = shapes >= DRAWING_SHAPES ? ' (drawn shapes, no text)' : ' (empty)';
                }
            }
            page.cleanup();
        } catch {
            damaged.push(number);
            notes.push(`Page ${number} could not be read.`);
        }
        // Letters of a font that does not say which character each shape is
        strange += body.match(/[\ue000-\uf8ff\ufffd\u0000-\u0008]/g)?.length ?? 0;
        if (text) text += '\n\n';
        pageStarts.push(text.length);
        text += pages > 1 ? `[Page ${number}]${what}\n${body}`.trimEnd() : body;
        read = number;
    }
    if (drawings.length > 0) {
        notes.push(`No text can be read on page${drawings.length === 1 ? '' : 's'} ${drawings.join(', ')}: only drawn shapes, which may be letters turned into shapes.`);
    }
    const missing: MissingText = {};
    const unread = [...scannedPages, ...drawings, ...damaged].sort((a, b) => a - b);
    if (unread.length > 0) missing.pages = unread;
    if (read < pages) {
        missing.rest = true;
        notes.push(`Only the first ${read} of ${pages} pages were read.`);
    }
    if (strange > 20 && strange > text.length * 0.2) {
        missing.letters = true;
        notes.push('The fonts of this PDF do not say which letters they show, so much of the text is unreadable. Ask for a photo of the page or the original file.');
    }
    const form = await formValues(unpdf, pdf);
    if (form.length > 0) text += `\n\n[Filled-in form fields]\n${form.join('\n')}`;
    await pdf.loadingTask?.destroy?.();
    return {
        format: 'pdf', text, pages, pageStarts,
        ...(scannedPages.length > 0 ? { scannedPages } : {}),
        ...(Object.keys(missing).length > 0 ? { missing } : {}),
        notes,
    };
}
