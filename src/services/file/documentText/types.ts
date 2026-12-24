/**
 * types.ts: what reading a document (PDF, Word, Excel) gives back, and how much of one is read.
 *
 * The files come from customers: they can be broken on purpose or by accident. Everything in this folder that opens one runs in
 * a process of its own (documentWorker.ts, started by DocumentReader.ts) with a deadline and a memory limit.
 */

export type DocumentFormat = 'pdf' | 'word' | 'excel' | 'html';

export interface DocumentText {
    format: DocumentFormat;
    /**
     * Pages and sheets start with a line of their own: "[Page 2]", "[Page 3] (a scan or a picture)", "[Sheet 1: Gia si] 24 rows x
     * 5 columns". Only a PDF of a single page has no such line.
     */
    text: string;
    /** PDF: how many pages the document has. */
    pages?: number;
    /** PDF: where page n + 1 starts in `text`, for the pages that were read. */
    pageStarts?: number[];
    /** PDF: pages that are a scan or a photo (counting from 1): what they say is not in `text`, at most a few words of it are. */
    scannedPages?: number[];
    /** Excel: the sheets that were read. `number` counts from 1 over all sheets, `start` is the place in `text`. */
    sheets?: Array<{ number: number; name: string; rows: number; columns: number; start: number }>;
    /** Word: pictures in the document that can be shown. */
    pictures?: number;
    /** What of the document is not in `text`, for whoever has to tell a person about it. */
    missing?: MissingText;
    /** The same and more in words, in English, without anything the sender wrote. */
    notes: string[];
}

export interface MissingText {
    /** It goes on: the limits below ended the reading. */
    rest?: true;
    /** PDF: pages with words that nobody can read here: scans, large pictures, letters drawn as shapes, damaged pages. */
    pages?: number[];
    /** PDF: the fonts do not say which letters they show, so much of the text is nonsense. */
    letters?: true;
    /** Excel: hidden sheets, columns or rows that are not empty. A price list often has the purchase prices there. */
    hidden?: true;
}

/** A page of a scanned PDF, or a picture of a Word document. */
export interface DocumentPicture {
    /** PDF: the page. Word: the position of the picture. Both count from 1. */
    number: number;
    mime: string;
    data: Buffer;
    /** PDF: the page also draws many shapes, which are not in the picture. They may be letters. */
    incomplete?: boolean;
}

export type DocumentErrorCode =
    /** Not a PDF, Word or Excel file. */
    | 'UNSUPPORTED'
    /** Opens only with a password. */
    | 'PASSWORD'
    /** Damaged, or not what it claims to be. */
    | 'BROKEN'
    /** Unpacks to more than the limits below, or needs more memory than the process may use. */
    | 'TOO_LARGE'
    | 'TIMEOUT';

export class DocumentError extends Error {
    constructor(readonly code: DocumentErrorCode, message: string = code) {
        super(message);
        this.name = 'DocumentError';
    }
}

/** Characters kept of one document: about 300 pages of plain text. */
export const MAX_TEXT_CHARS = 1_000_000;
export const MAX_PDF_PAGES = 300;
export const MAX_SHEETS = 50;
export const MAX_SHEET_ROWS = 5000;
export const MAX_SHEET_COLUMNS = 256;
/** An Office file is a zip: all parts that are read may unpack to this much together, one of them to half of it. */
export const MAX_UNPACKED_BYTES = 200 * 1024 * 1024;
/** Pictures of one request (pages of a scan). */
export const MAX_PICTURES = 3;
/** Longest side of a drawn page, in pixels. */
export const PICTURE_SIDE = 1568;
