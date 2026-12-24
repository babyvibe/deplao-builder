/**
 * pdfPictures.ts: the pages of a scanned PDF as pictures.
 *
 * A page without any text is a scan or a photo. It cannot be drawn like a normal page here (that takes a canvas), but such a page
 * is nothing but pictures laid on paper: this lays them down the same way.
 */
import * as zlib from 'zlib';
import { openPdf, walkOperations, type Matrix } from './pdfFile';
import { PICTURE_SIDE, type DocumentPicture } from './types';

/** A picture that claims to be larger than this is skipped: 40 megapixels, an A3 page at 400 dpi. */
const MAX_IMAGE_PIXELS = 40_000_000;
/** So many drawn shapes are more than a frame or a few lines: the letters of the page may be among them. */
const MANY_SHAPES = 20;

interface Bitmap { width: number; height: number; data: Uint8Array }

/** The colour of one pixel of a picture as PDF.js hands it over: 1 bit grey, 24 bit RGB or 32 bit RGBA. Alpha 0 = nothing there. */
function pixelReader(image: any, isMask: boolean, kinds: any): ((x: number, y: number, out: number[]) => void) | null {
    const { data, width, kind } = image ?? {};
    if (!data) return null;
    if (kind === kinds.RGB_24BPP || kind === kinds.RGBA_32BPP) {
        const step = kind === kinds.RGB_24BPP ? 3 : 4;
        return (x, y, out) => {
            const p = (y * width + x) * step;
            out[0] = data[p]; out[1] = data[p + 1]; out[2] = data[p + 2]; out[3] = step === 4 ? data[p + 3] : 255;
        };
    }
    if (!isMask && kind !== kinds.GRAYSCALE_1BPP) return null;
    const row = Math.ceil(width / 8);
    return (x, y, out) => {
        const bit = (data[y * row + (x >> 3)] >> (7 - (x & 7))) & 1;
        const shade = isMask || bit === 0 ? 0 : 255;
        out[0] = shade; out[1] = shade; out[2] = shade; out[3] = isMask && bit === 1 ? 0 : 255;
    };
}

/** Lays one picture on the paper. `place` maps the unit square of the picture to pixels of the paper; its first row is on top. */
function lay(paper: Bitmap, image: any, place: Matrix, read: (x: number, y: number, out: number[]) => void): void {
    const [a, b, c, d, e, f] = place;
    const area = a * d - b * c;
    if (!Number.isFinite(area) || Math.abs(area) < 1e-6) return;
    const xs = [e, e + a, e + c, e + a + c];
    const ys = [f, f + b, f + d, f + b + d];
    const left = Math.max(0, Math.floor(Math.min(...xs)));
    const right = Math.min(paper.width, Math.ceil(Math.max(...xs)));
    const top = Math.max(0, Math.floor(Math.min(...ys)));
    const bottom = Math.min(paper.height, Math.ceil(Math.max(...ys)));
    // A scan has several pixels for one of ours: the average of a few keeps small letters readable
    const samples = Math.max(1, Math.min(4, Math.round(Math.sqrt((image.width * image.height) / Math.abs(area)))));
    const pixel = [0, 0, 0, 0];
    for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
            let red = 0; let green = 0; let blue = 0; let alpha = 0;
            for (let n = 0; n < samples * samples; n++) {
                const px = x + ((n % samples) + 0.5) / samples - e;
                const py = y + (Math.floor(n / samples) + 0.5) / samples - f;
                const u = (d * px - c * py) / area;
                const v = (a * py - b * px) / area;
                if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
                read(Math.floor(u * image.width), Math.min(image.height - 1, Math.floor((1 - v) * image.height)), pixel);
                red += pixel[0] * pixel[3]; green += pixel[1] * pixel[3]; blue += pixel[2] * pixel[3]; alpha += pixel[3];
            }
            if (alpha === 0) continue;
            const cover = alpha / (255 * samples * samples);
            const p = (y * paper.width + x) * 3;
            paper.data[p] = Math.round((red / alpha) * cover + paper.data[p] * (1 - cover));
            paper.data[p + 1] = Math.round((green / alpha) * cover + paper.data[p + 1] * (1 - cover));
            paper.data[p + 2] = Math.round((blue / alpha) * cover + paper.data[p + 2] * (1 - cover));
        }
    }
}

function encodePng({ width, height, data }: Bitmap): Buffer {
    const chunk = (type: string, body: Buffer): Buffer => {
        const out = Buffer.alloc(12 + body.length);
        out.writeUInt32BE(body.length, 0);
        out.write(type, 4, 'latin1');
        body.copy(out, 8);
        out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
        return out;
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header[8] = 8;
    header[9] = 2;
    const rows = Buffer.alloc((width * 3 + 1) * height);
    for (let y = 0; y < height; y++) rows.set(data.subarray(y * width * 3, (y + 1) * width * 3), y * (width * 3 + 1) + 1);
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows, { level: 6 })), chunk('IEND', Buffer.alloc(0)),
    ]);
}

let crcTable: Uint32Array | null = null;
function crc32(bytes: Uint8Array): number {
    crcTable ??= Uint32Array.from({ length: 256 }, (_, n) => {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        return c >>> 0;
    });
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}

/** Draws the pictures of the given pages (counting from 1). Pages without any picture that can be drawn are left out. */
export async function pdfPictures(bytes: Uint8Array, numbers: readonly number[]): Promise<DocumentPicture[]> {
    const { pdf, unpdf, OPS, ImageKind } = await openPdf(bytes, MAX_IMAGE_PIXELS);
    unpdf.registerImageDecoders();
    const out: DocumentPicture[] = [];
    for (const number of numbers) {
        if (number < 1 || number > pdf.numPages) continue;
        const page = await pdf.getPage(number);
        const natural = page.getViewport({ scale: 1 });
        const scale = PICTURE_SIDE / Math.max(natural.width, natural.height, 1);
        const view = page.getViewport({ scale });
        const paper: Bitmap = {
            width: Math.max(1, Math.round(view.width)), height: Math.max(1, Math.round(view.height)), data: new Uint8Array(0),
        };
        if (paper.width * paper.height > PICTURE_SIDE * PICTURE_SIDE) continue;
        paper.data = new Uint8Array(paper.width * paper.height * 3).fill(255);
        const objectOf = (id: string): Promise<any> => new Promise(resolve => (id.startsWith('g_') ? page.commonObjs : page.objs).get(id, resolve));
        const found: Array<{ image: any; isMask: boolean; place: Matrix }> = [];
        let shapes = 0;
        walkOperations(await page.getOperatorList(), OPS, view.transform as Matrix, (operation, args, place) => {
            if (operation === OPS.paintImageXObject || operation === OPS.paintInlineImageXObject) found.push({ image: args[0], isMask: false, place });
            else if (operation === OPS.paintImageMaskXObject) found.push({ image: typeof args[0]?.data === 'string' ? args[0].data : args[0], isMask: true, place });
            else if (operation === OPS.constructPath && args[0] !== OPS.endPath) shapes++;
        });
        let drawn = 0;
        for (const { image, isMask, place } of found) {
            const bitmap = typeof image === 'string' ? await objectOf(image) : image;
            const read = pixelReader(bitmap, isMask, ImageKind);
            if (!read) continue;
            lay(paper, bitmap, place, read);
            drawn++;
        }
        page.cleanup();
        if (drawn > 0) out.push({ number, mime: 'image/png', data: encodePng(paper), ...(shapes > MANY_SHAPES ? { incomplete: true } : {}) });
    }
    await pdf.loadingTask?.destroy?.();
    return out;
}
