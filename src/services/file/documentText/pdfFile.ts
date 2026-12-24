/**
 * pdfFile.ts: opens a PDF with PDF.js (through unpdf, which ships it without a browser or a native module) and walks over what a
 * page draws.
 */
import { DocumentError } from './types';

export type Matrix = [number, number, number, number, number, number];

/** First `inner`, then `outer`. */
export function combine(outer: Matrix, inner: Matrix): Matrix {
    return [
        outer[0] * inner[0] + outer[2] * inner[1], outer[1] * inner[0] + outer[3] * inner[1],
        outer[0] * inner[2] + outer[2] * inner[3], outer[1] * inner[2] + outer[3] * inner[3],
        outer[0] * inner[4] + outer[2] * inner[5] + outer[4], outer[1] * inner[4] + outer[3] * inner[5] + outer[5],
    ];
}

/** unpdf ships as an ES module only. require() takes those since Node 22; a real import() (TypeScript would rewrite it) is the way around it. */
async function loadUnpdf(): Promise<any> {
    const file = require.resolve('unpdf');
    try {
        return require(file);
    } catch (err: any) {
        if (err?.code !== 'ERR_REQUIRE_ESM' && err?.code !== 'ERR_REQUIRE_ASYNC_MODULE') throw err;
        const { pathToFileURL } = require('url') as typeof import('url');
        return new Function('url', 'return import(url)')(pathToFileURL(file).href);
    }
}

/** `maxImagePixels`: pictures larger than this are left out, which saves most of the time when only the text is wanted. */
export async function openPdf(bytes: Uint8Array, maxImagePixels: number): Promise<{ pdf: any; unpdf: any; OPS: any; ImageKind: any }> {
    const unpdf = await loadUnpdf();
    const { OPS, ImageKind } = await unpdf.getResolvedPDFJS();
    try {
        // PDF.js takes the buffer over: it gets a copy
        const pdf = await unpdf.getDocumentProxy(Uint8Array.from(bytes), {
            verbosity: 0, maxImageSize: maxImagePixels, isOffscreenCanvasSupported: false, isImageDecoderSupported: false, enableXfa: false,
        });
        return { pdf, unpdf, OPS, ImageKind };
    } catch (err: any) {
        throw new DocumentError(err?.name === 'PasswordException' ? 'PASSWORD' : 'BROKEN', String(err?.message || err));
    }
}

/** Every drawing command of a page, and every change of the matrix, with the matrix in force there. `start` maps the page to where it is wanted. */
export function walkOperations(
    { fnArray, argsArray }: { fnArray: number[]; argsArray: any[] }, OPS: any, start: Matrix, visit: (operation: number, args: any, place: Matrix) => void,
): void {
    let place = start;
    const saved: Matrix[] = [];
    /** One entry per open group: true = it only says how see-through something else is. */
    const groups: boolean[] = [];
    fnArray.forEach((operation, i) => {
        const args = argsArray[i];
        switch (operation) {
            case OPS.save: saved.push(place); break;
            case OPS.transform:
                place = combine(place, args as Matrix);
                if (!groups.includes(true)) visit(operation, args, place);
                break;
            case OPS.paintFormXObjectBegin:
                saved.push(place);
                if (args?.[0]) place = combine(place, args[0] as Matrix);
                break;
            // A stamp or a signature laid on the page
            case OPS.beginAnnotation:
                saved.push(place);
                place = combine(start, combine(Array.from(args[2]) as Matrix, Array.from(args[3]) as Matrix));
                break;
            case OPS.restore: case OPS.paintFormXObjectEnd: case OPS.endAnnotation: place = saved.pop() ?? place; break;
            case OPS.beginGroup: groups.push(!!args?.[0]?.smask); break;
            case OPS.endGroup: groups.pop(); break;
            default: if (!groups.includes(true)) visit(operation, args, place);
        }
    });
}
