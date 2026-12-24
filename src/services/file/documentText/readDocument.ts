/**
 * readDocument.ts: tells what a file is by its content (never by its name) and hands it to the right reader. Runs in the process
 * of documentWorker.ts; only documentContainer() is cheap and safe enough for the main process.
 */
import { decodeText } from './decodeText';
import { htmlText } from './htmlText';
import { pdfPictures } from './pdfPictures';
import { pdfText } from './pdfText';
import { rtfText } from './rtfText';
import { isSpreadsheetZip, openContainer, sheetText } from './sheetText';
import { DocumentError, MAX_PICTURES, MAX_TEXT_CHARS, type DocumentPicture, type DocumentText } from './types';
import { docText, docxText, wordPictures, wordXmlText } from './wordText';
import { ZipParts } from './zipParts';

export type DocumentContainer = 'pdf' | 'zip' | 'ole' | 'rtf' | 'sheetXml' | 'wordXml' | 'html';

const PICTURE_MIME: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' };

/** What the first bytes say: a PDF, a zip (docx, xlsx, ods...), an OLE container (doc, xls...), RTF, HTML, or none of them (null). */
export function documentContainer(bytes: Buffer): DocumentContainer | null {
    if (bytes.length < 8) return null;
    if (bytes.readUInt32LE(0) === 0x04034b50) return 'zip';
    if (bytes.readUInt32BE(0) === 0xd0cf11e0 && bytes.readUInt32BE(4) === 0xa1b11ae1) return 'ole';
    // Some programs put a few bytes in front of the header
    if (bytes.subarray(0, 1024).includes('%PDF-')) return 'pdf';
    const start = decodeText(bytes.subarray(0, 4096)).trimStart();
    if (/^\{\\rtf/.test(start)) return 'rtf';
    if (/<(?:\w+:)?Workbook\b[^>]*urn:schemas-microsoft-com:office:spreadsheet/.test(start)) return 'sheetXml';
    if (/<(?:w:wordDocument|pkg:package)\b/.test(start)) return 'wordXml';
    return /^<(?:!doctype html|html|head|body|meta|table|style)\b/i.test(start.replace(/^(?:<\?xml[^>]*>|<!--[\s\S]*?-->|\s)+/, '')) ? 'html' : null;
}

function isWordZip(zip: ZipParts): boolean {
    return zip.names().some(name => /^word\/document\d*\.xml$/i.test(name));
}

async function readText(bytes: Buffer): Promise<DocumentText> {
    switch (documentContainer(bytes)) {
        case 'pdf': return pdfText(bytes);
        case 'zip': {
            const zip = new ZipParts(bytes);
            if (isWordZip(zip)) return docxText(zip);
            if (isSpreadsheetZip(zip)) return sheetText(zip);
            throw new DocumentError('UNSUPPORTED');
        }
        case 'ole': {
            const stream = openContainer(bytes);
            // A docx or xlsx with a password is an OLE container around the encrypted file
            if (stream('EncryptedPackage')) throw new DocumentError('PASSWORD');
            if (stream('WordDocument')) return docText(stream);
            if (stream('Workbook') || stream('Book')) return sheetText(bytes);
            throw new DocumentError('UNSUPPORTED');
        }
        case 'rtf': return rtfText(bytes);
        case 'sheetXml': return sheetText(Buffer.from(decodeText(bytes)));
        case 'wordXml': return wordXmlText(decodeText(bytes));
        case 'html': return { format: 'html', text: htmlText(decodeText(bytes)), notes: [] };
        default: throw new DocumentError('UNSUPPORTED');
    }
}

export async function readDocument(bytes: Buffer): Promise<DocumentText> {
    const out = await readText(bytes);
    if (out.text.length > MAX_TEXT_CHARS) {
        out.text = out.text.slice(0, MAX_TEXT_CHARS);
        out.missing = { ...out.missing, rest: true };
        out.notes.push('The document is very long: only its beginning was read.');
    }
    return out;
}

/** Pages of a scanned PDF, or pictures of a Word document, by number (from 1). At most MAX_PICTURES. */
export async function readPictures(bytes: Buffer, numbers: readonly number[]): Promise<DocumentPicture[]> {
    const wanted = numbers.slice(0, MAX_PICTURES);
    const container = documentContainer(bytes);
    if (container === 'pdf') return pdfPictures(bytes, wanted);
    if (container !== 'zip') return [];
    const zip = new ZipParts(bytes);
    const names = wordPictures(zip);
    return wanted.filter(number => names[number - 1]).map(number => {
        const name = names[number - 1];
        return { number, mime: PICTURE_MIME[name.slice(name.lastIndexOf('.') + 1).toLowerCase()] ?? 'image/jpeg', data: Buffer.from(zip.read(name)!) };
    });
}
