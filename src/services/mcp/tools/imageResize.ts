/**
 * imageResize.ts: pictures for get_attachment are shrunk before they go to an agent (docs/mcp/tools.md §3.2).
 *
 * Claude reads pictures up to about 1568 px on the long side, larger ones only cost tokens. The default resizer uses the
 * `nativeImage` of Electron (no extra library) and is reached through a lazy require, so this module loads without Electron
 * (tests inject their own resizer). When nothing can decode the picture the tool falls back to the original if it is small.
 */

/** Longest side of a picture sent to an agent, in pixels. */
export const MAX_IMAGE_SIDE = 1568;
export const JPEG_QUALITY = 80;
/** Without a resizer the original goes out only when it is at most this big. */
export const FALLBACK_MAX_BYTES = 5 * 1024 * 1024;
/**
 * The pictures of one result, together. Claude Desktop refuses a result of more than 1,048,576 characters, and base64 takes 4 of
 * them for 3 bytes. A picture within the size limit that is not bigger than this stays as it is.
 */
export const MAX_PICTURES_BYTES = 700_000;
/** Tried one after the other when a picture is still bigger than that. */
const LOWER_QUALITIES = [60, 40];

/** Image formats an MCP client can show. */
export const SHOWABLE_IMAGE_TYPES: ReadonlySet<string> = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

export interface ResizeInput {
    data: Buffer;
    mimeType: string;
    maxSide: number;
    quality: number;
}

export interface ResizeOutput {
    data: Buffer;
    mimeType: string;
    width: number;
    height: number;
    /** false when the picture was returned as it came. */
    resized: boolean;
}

/** null = this resizer cannot decode the picture (or does not exist here). */
export type ImageResizer = (input: ResizeInput) => Promise<ResizeOutput | null>;

/** The resizer of the app: Electron `nativeImage`. */
export const nativeImageResizer: ImageResizer = async ({ data, mimeType, maxSide, quality }) => {
    let nativeImage: any;
    try {
        // Lazy on purpose: outside Electron this gives the path of the binary (a string), which has no nativeImage.
        nativeImage = require('electron').nativeImage;
    } catch {
        return null;
    }
    if (!nativeImage || typeof nativeImage.createFromBuffer !== 'function') return null;

    const image = nativeImage.createFromBuffer(data);
    if (!image || image.isEmpty()) return null;
    const { width, height } = image.getSize();
    if (!width || !height) return null;

    const longest = Math.max(width, height);
    if (longest <= maxSide && SHOWABLE_IMAGE_TYPES.has(mimeType) && data.length <= MAX_PICTURES_BYTES) {
        return { data, mimeType, width, height, resized: false };
    }
    const scale = Math.min(1, maxSide / longest);
    const target = scale < 1
        ? image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'good' })
        : image;
    const size = target.getSize();
    let encoded: Buffer = target.toJPEG(quality);
    for (const lower of LOWER_QUALITIES) {
        if (encoded.length > MAX_PICTURES_BYTES && lower < quality) encoded = target.toJPEG(lower);
    }
    return { data: encoded, mimeType: 'image/jpeg', width: size.width, height: size.height, resized: scale < 1 };
};
