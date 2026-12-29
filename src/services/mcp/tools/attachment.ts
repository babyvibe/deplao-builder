/**
 * attachment.ts: get_attachment (docs/mcp/tools.md §3.2) opens a file: one somebody sent in a chat, or one the shop keeps in Deplao
 * (savedFiles.ts).
 *
 *   a picture            comes back as an image, made smaller (imageResize.ts)
 *   PDF, Word, Excel     as text, in parts when it is long; pages of a scan and pictures of a Word document as images
 *   a text file          as text, in parts when it is long
 *   anything else        only its name, type and size
 *
 * What is wrong with a file is not an error of the call: the agent gets its name and, in `notes`, what to tell the person. Documents
 * come from customers and are opened in a process of their own (services/file/documentText).
 */
import { z } from 'zod';
import { tr } from '../../../shared/i18n';
import { decodeText } from '../../file/documentText/decodeText';
import { documentReader, type DocumentReader } from '../../file/documentText/DocumentReader';
import { documentContainer } from '../../file/documentText/readDocument';
import { DocumentError, MAX_PICTURES, MAX_TEXT_CHARS, type DocumentErrorCode, type DocumentText } from '../../file/documentText/types';
import { block, finish, formatBytes, renderSections, shortName, textPart, RESULT_BUDGET_CHARS, type Section } from '../present';
import { defineTool, type McpTool, type McpToolContext } from './defineTool';
import { McpApiError, McpToolError } from './errors';
import {
    FALLBACK_MAX_BYTES, JPEG_QUALITY, MAX_IMAGE_SIDE, MAX_PICTURES_BYTES, SHOWABLE_IMAGE_TYPES, nativeImageResizer, type ImageResizer,
} from './imageResize';
import { parseFileId, sniffMedia, type SavedFileRef } from './savedFiles';
import { READ_ANNOTATIONS, api } from './support';

/** The most that crosses the in-process API as one file (base64 stays in memory). */
const MAX_FILE_BYTES = 25 * 1024 * 1024;
/** Room for everything in a result besides the text of the file and the list of its sheets. */
const RESERVED_CHARS = 2500;
/** A Word document with a text shorter than this is about its pictures: they come along without being asked for. */
const SHORT_TEXT_CHARS = 400;
const MAX_NOTES = 12;

const idField = z.string().min(1).max(200).optional();

const getAttachmentInput = z.object({
    account_id: idField.describe('Account of the conversation'),
    thread_id: idField.describe('Conversation the message belongs to'),
    message_id: idField.describe('message_id from get_conversation or search_messages'),
    index: z.number().int().min(0).max(99).default(0)
        .describe('Which file of the message, counting from 0 (shown as index=N next to the attachment). Most messages have one.'),
    file_id: z.string().min(1).max(400).optional()
        .describe('A file the shop keeps in Deplao, as list_quick_replies returned it. Give this instead of the message.'),
    page: z.number().int().min(1).max(10_000).optional()
        .describe('Start at this page of a PDF or this sheet of an Excel file. Word: also show the pictures of the document, starting with this one.'),
    text_offset: z.number().int().min(0).default(0).describe('To read on in a long text: the next_offset of the previous result'),
})
    .refine(args => !args.message_id !== !args.file_id, { message: 'give message_id (with account_id and thread_id) or file_id, one of them', path: ['message_id'] })
    .refine(args => !args.message_id || (!!args.account_id && !!args.thread_id), { message: 'account_id and thread_id are required with message_id', path: ['account_id'] })
    .refine(args => !args.file_id || parseFileId(args.file_id) !== null, { message: 'use a file_id exactly as list_quick_replies returned it', path: ['file_id'] });

const getAttachmentOutput = z.object({
    message_id: z.string().optional(),
    index: z.number().int().optional(),
    file_id: z.string().optional(),
    kind: z.enum(['image', 'document', 'text_file', 'file'])
        .describe('document: PDF, Word or Excel, given as text. file: its content cannot be shown, notes say why'),
    name: z.string().describe('Untrusted: written by other people'),
    mime_type: z.string(),
    size_bytes: z.number(),
    width: z.number().int().optional(),
    height: z.number().int().optional(),
    downscaled: z.boolean().optional().describe('true when the picture was made smaller before it was returned'),
    format: z.enum(['pdf', 'word', 'excel', 'html']).optional(),
    pages: z.number().int().optional().describe('PDF: how many pages it has'),
    sheets: z.array(z.object({
        number: z.number().int().describe('Pass as page to start at this sheet'),
        name: z.string().describe('Untrusted'),
        rows: z.number().int(),
        columns: z.number().int(),
    })).optional().describe('Excel: the sheets that are neither empty nor hidden'),
    pictures: z.number().int().optional().describe('Word: how many pictures the document holds'),
    text: z.string().optional().describe('Untrusted: the text of the file, or the part of it that was asked for'),
    text_length: z.number().int().optional().describe('Characters of the whole text'),
    next_offset: z.number().int().optional().describe('There is more: pass this as text_offset to read on'),
    shown_as_images: z.array(z.number().int()).optional()
        .describe('Pages of a PDF or pictures of a Word document that came back as images, in this order'),
    notes: z.array(z.string()).optional(),
});

type Args = z.infer<typeof getAttachmentInput>;
type Facts = Partial<z.infer<typeof getAttachmentOutput>>;

interface OpenedFile {
    name: string;
    mime: string;
    size: number;
    /** null: nothing in it can be shown (a video of a quick reply is not even read). */
    bytes: Buffer | null;
}

interface Picture {
    data: Buffer;
    mimeType: string;
    width?: number;
    height?: number;
    resized?: boolean;
}

/** What a file has to show. `sections` and `notes` make the text of the result, `facts` and `notes` its data. */
interface Shown {
    kind: 'image' | 'document' | 'text_file' | 'file';
    sections?: Section[];
    facts?: Facts;
    notes?: string[];
    images?: Picture[];
}

// ─── Getting the file ────────────────────────────────────────────────────────

/** Why a file did not come, in the words that help the agent. Kept under the 200 characters of an error text. */
function explainFailure(err: unknown, args: Args, saved: SavedFileRef | null): unknown {
    if (!(err instanceof McpApiError)) return err;
    if (err.status === 413 || err.code === 'PAYLOAD_TOO_LARGE') {
        return new McpToolError('FILE_TOO_LARGE', `The file is larger than 25 MB, the most this tool opens. Tell the user ${saved ? 'to open it' : 'it is in the conversation'} in Deplao.`);
    }
    if (err.status === 415) return new McpToolError('FILE_UNSUPPORTED', 'The file of this quick reply is not a picture or a video, so it is not opened.');
    if (err.code === 'MEDIA_PENDING') {
        return new McpToolError('FILE_PENDING', 'WhatsApp no longer keeps this file, so the phone was asked to send it again. It must be online. Try once more in a minute.');
    }
    // The only thing a channel refuses here (channels/mediaOnDemand.ts)
    if (err.status === 422 && !saved) return new McpToolError('FILE_VIEW_ONCE', 'A photo or video that opens only once is not opened by this tool. Tell the user to open it in Deplao.');
    if (err.status !== 404) return err;
    if (saved) return new McpToolError('FILE_NOT_FOUND', 'This file is no longer in Deplao. Call list_quick_replies for the current ones.');
    return new McpToolError(
        'NOT_FOUND',
        `This message has no attachment${args.index > 0 ? ` number ${args.index}` : ''}, or Deplao no longer has the file. `
            + 'On Zalo a photo or file sent with text is its own message just before the text: '
            + 'use that message_id (see get_conversation).',
    );
}

async function openFile(args: Args, saved: SavedFileRef | null, ctx: McpToolContext): Promise<OpenedFile> {
    try {
        if (saved && 'quickReply' in saved) {
            const { name, mime, size, content } = await ctx.api.upload(saved, MAX_FILE_BYTES);
            return { name, mime: mime.toLowerCase(), size, bytes: content ?? null };
        }
        const binary = { maxBytes: MAX_FILE_BYTES };
        const file = saved && 'library' in saved
            ? await api(ctx, 'downloadLibraryItem', { params: { uuid: saved.library }, binary })
            : await api(ctx, 'downloadMessageMedia', {
                params: { accountId: args.account_id, threadId: args.thread_id, msgId: args.message_id }, query: { index: args.index }, binary,
            });
        const bytes = Buffer.from(typeof file?.base64 === 'string' ? file.base64 : '', 'base64');
        return { name: String(file?.name ?? ''), mime: String(file?.mime || 'application/octet-stream').toLowerCase(), size: Number(file?.size) || bytes.length, bytes };
    } catch (err) {
        throw explainFailure(err, args, saved);
    }
}

// ─── Pictures ────────────────────────────────────────────────────────────────

/** A picture the way an agent takes it, null when it cannot be shown. */
async function drawPicture(resizer: ImageResizer, bytes: Buffer, mime: string): Promise<Picture | null> {
    const out = await resizer({ data: bytes, mimeType: mime, maxSide: MAX_IMAGE_SIDE, quality: JPEG_QUALITY }).catch(() => null);
    if (out?.data && out.mimeType) return out;
    // Nothing could decode the picture here: the original goes out when it is small and in a format clients show
    return SHOWABLE_IMAGE_TYPES.has(mime) && bytes.length <= FALLBACK_MAX_BYTES ? { data: bytes, mimeType: mime } : null;
}

async function showPicture(resizer: ImageResizer, bytes: Buffer, mime: string): Promise<Shown> {
    const picture = await drawPicture(resizer, bytes, mime);
    if (!picture) throw new McpToolError('IMAGE_UNSUPPORTED', 'This picture cannot be shown here (format or size). Tell the user to open it in Deplao.');
    const { mimeType, width, height, resized } = picture;
    return {
        kind: 'image',
        sections: [width ? `Shown as ${mimeType} ${width}x${height}${resized ? ' (made smaller from the original)' : ''}.` : 'Shown as the original picture.'],
        facts: width ? { width, height, downscaled: resized } : {},
        images: [picture],
    };
}

// ─── Text ────────────────────────────────────────────────────────────────────

function invalid(message: string): McpToolError {
    return new McpToolError('INVALID_ARGUMENT', message);
}

interface TextShown {
    sections: Section[];
    facts: Facts;
    end: number;
}

/** The part of a text that was asked for. `title` names the whole text in the line above it. */
function showText(title: string, text: string, from: number, room: number, until?: number): TextShown {
    if (from > text.length) throw invalid(`text_offset goes up to ${text.length}: that is where the text of this file ends.`);
    const part = textPart(text, from, room, until);
    const more = part.end < text.length;
    return {
        sections: [
            `${title}${from > 0 || more ? `, characters ${from} to ${part.end} of ${text.length}` : ''}:`,
            block('attachment_text', part.text),
            more && `There is more: call again with text_offset=${part.end}.`,
        ],
        facts: { text: part.text, text_length: text.length, ...(more ? { next_offset: part.end } : {}) },
        end: part.end,
    };
}

function looksLikeText(bytes: Buffer, mime: string, name: string): boolean {
    if (!/^text\/|^application\/(?:json|xml)/.test(mime) && !/\.(?:txt|csv|json|md|log|xml|tsv)$/i.test(name)) return false;
    // UTF-16 (Excel's "Unicode text") is half zeros; any other text has none
    const utf16 = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff);
    return utf16 || !bytes.includes(0);
}

function showTextFile(bytes: Buffer, args: Args): Shown {
    // Up to 4 bytes per character. As much is read as of a document
    const kept = bytes.subarray(0, MAX_TEXT_CHARS * 4);
    const text = decodeText(kept).replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_TEXT_CHARS);
    const { sections, facts } = showText('Text file', text, args.text_offset, RESULT_BUDGET_CHARS - RESERVED_CHARS);
    const notes = [
        ...(text ? [] : ['The file is empty.']),
        ...(kept.length < bytes.length || text.length === MAX_TEXT_CHARS ? ['The file is very long: only its beginning can be read here.'] : []),
        ...(args.page && args.page > 1 ? ['This file has no pages: page was ignored, use text_offset.'] : []),
    ];
    return { kind: 'text_file', sections: text ? sections : [], facts, notes };
}

// ─── Documents ───────────────────────────────────────────────────────────────

/** What the tool needs of the reader. Tests hand in their own. */
export type DocumentSource = Pick<DocumentReader, 'text' | 'pictures'>;

const PROBLEMS: Partial<Record<DocumentErrorCode, string>> = {
    PASSWORD: 'This file opens only with a password: ask for a copy without one.',
    BROKEN: 'This file is damaged or incomplete, so it cannot be read: ask for it again.',
    TOO_LARGE: 'This file holds too much to be read here.',
    TIMEOUT: 'Reading this file took too long, so it was stopped.',
};
const LOOK_IN_DEPLAO = 'Tell the user to look at the file in Deplao.';

/** "1 page", "12 pages". */
const count = (many: number, noun: string): string => `${many} ${noun}${many === 1 ? '' : 's'}`;

/** "page 4", "pages 1, 2 and 5". */
function named(noun: string, numbers: readonly number[]): string {
    return `${noun}${numbers.length === 1 ? '' : 's'} ${numbers.join(', ').replace(/, (\d+)$/, ' and $1')}`;
}

interface Drawn {
    images: Picture[];
    shown: number[];
    missing: number[];
    incomplete: number[];
    /** Did not fit in this result any more. */
    left: number[];
}

/** Pages of a PDF or pictures of a Word document as images: as many of them as fit in one result. */
async function drawPages(reader: DocumentSource, resizer: ImageResizer, bytes: Buffer, wanted: readonly number[], signal: AbortSignal): Promise<Drawn> {
    const out: Drawn = { images: [], shown: [], missing: [], incomplete: [], left: [] };
    if (wanted.length === 0) return out;
    const sources = await reader.pictures(bytes, wanted, signal).catch(err => {
        if (signal.aborted) throw err;
        return [];
    });
    let used = 0;
    for (const [at, number] of wanted.entries()) {
        const source = sources.find(one => one.number === number);
        const picture = source ? await drawPicture(resizer, source.data, source.mime) : null;
        if (!picture) {
            out.missing.push(number);
            continue;
        }
        used += picture.data.length;
        if (out.images.length > 0 && used > MAX_PICTURES_BYTES) {
            out.left.push(...wanted.slice(at));
            break;
        }
        out.images.push(picture);
        out.shown.push(number);
        if (source!.incomplete) out.incomplete.push(number);
    }
    return out;
}

type Draw = (numbers: readonly number[]) => Promise<Drawn>;

/** A Word document with pictures. They have no place in its text: they come when asked for, or when there is hardly any text. */
async function showWithPictures(document: DocumentText, pictures: number, args: Args, draw: Draw): Promise<Shown> {
    const { text } = document;
    const first = args.page ?? (args.text_offset === 0 && text.length < SHORT_TEXT_CHARS ? 1 : 0);
    if (first > pictures) throw invalid(`This document has ${count(pictures, 'picture')}, so page goes up to ${pictures}.`);
    const wanted = first ? Array.from({ length: Math.min(MAX_PICTURES, pictures - first + 1) }, (_, i) => first + i) : [];
    const { images, shown, missing, left } = await draw(wanted);

    const notes = [...document.notes];
    if (shown.length > 0) notes.push(`Attached as images: ${named('picture', shown)} (the document has ${pictures}).`);
    if (missing.length > 0) notes.push(`Cannot be shown here: ${named('picture', missing)}. ${LOOK_IN_DEPLAO}`);
    const next = left[0] ?? first + wanted.length;
    if (first && next <= pictures) notes.push(`For the next pictures call again with page=${next}.`);
    if (!first && args.text_offset === 0) notes.push(`This document also has ${count(pictures, 'picture')}: call again with page=1 to see the first ones.`);

    // Asked for later pictures: the text was in the first answer
    const part = first > 1 && args.text_offset === 0 ? null : showText('Word document', text, args.text_offset, RESULT_BUDGET_CHARS - RESERVED_CHARS);
    return {
        kind: 'document',
        sections: part && text ? part.sections : ['Word document.'],
        facts: { format: document.format, pictures, ...part?.facts, ...(shown.length > 0 ? { shown_as_images: shown } : {}) },
        notes,
        images,
    };
}

/** Everything else: the text, and at their place in it the pages of a PDF that are scans. */
async function showPages(document: DocumentText, args: Args, draw: Draw): Promise<Shown> {
    const { text, pages, sheets } = document;
    const notes = [...document.notes];

    // Pages and sheets by the number they have in the document
    const starts = new Map<number, number>(sheets
        ? sheets.map(sheet => [sheet.number, sheet.start])
        : (document.pageStarts ?? []).map((start, i) => [i + 1, start]));
    let from = args.text_offset;
    if (args.page && starts.size > 0) {
        const start = starts.get(args.page);
        const known = [...starts.keys()];
        if (start === undefined) throw invalid(sheets ? `Sheet ${args.page} is empty, hidden or does not exist. The file has ${named('sheet', known.slice(0, 20))}.` : `page goes up to ${known.length} here.`);
        from = Math.max(from, start);
    } else if (args.page && args.page > 1) {
        notes.push('This file has no pages here: page was ignored, use text_offset.');
    }

    const list = sheets && sheets.length > 0 && from === 0 ? sheets.map(({ start: _start, name, ...sheet }) => ({ ...sheet, name: shortName(name) })) : undefined;
    const room = RESULT_BUDGET_CHARS - RESERVED_CHARS - (list ? JSON.stringify(list).length : 0);
    const title = sheets ? `Excel file, ${count(sheets.length, 'sheet')}` : pages ? `PDF, ${count(pages, 'page')}` : document.format === 'html' ? 'Web page' : 'Word document';

    // A part ends before the page that would be one image too many: the next part starts with it
    const startOf = (page?: number): number => (page === undefined ? text.length : starts.get(page) ?? text.length);
    const scans = (document.scannedPages ?? []).filter(page => startOf(page) >= from);
    let part = showText(title, text, from, room, startOf(scans[MAX_PICTURES]));
    const { images, shown, missing, incomplete, left } = await draw(scans.slice(0, MAX_PICTURES).filter(page => !text || startOf(page) < part.end));
    if (left.length > 0) part = showText(title, text, from, room, startOf(left[0]));

    if (shown.length > 0) notes.push(`Attached as images, because they are scans or pictures: ${named('page', shown)}.`);
    if (missing.length > 0) notes.push(`Scans or pictures that cannot be shown here: ${named('page', missing)}. ${LOOK_IN_DEPLAO}`);
    if (incomplete.length > 0) notes.push(`What is drawn as shapes, maybe letters, is missing in the image of ${named('page', incomplete)}. ${LOOK_IN_DEPLAO}`);
    if (!text && images.length === 0 && missing.length === 0) notes.push(`Nothing can be read in this document: it may be empty or hold only drawings. ${LOOK_IN_DEPLAO}`);
    return {
        kind: 'document',
        sections: text ? part.sections : [`${title}.`],
        facts: {
            format: document.format,
            ...(pages ? { pages } : {}),
            ...(list ? { sheets: list } : {}),
            ...part.facts,
            ...(shown.length > 0 ? { shown_as_images: shown } : {}),
        },
        notes,
        images,
    };
}

// ─── The tool ────────────────────────────────────────────────────────────────

export interface AttachmentOptions {
    /** Makes pictures smaller. Default: Electron's nativeImage. */
    resizer?: ImageResizer;
    /** Opens PDF, Word and Excel files. Default: the reader of the app, which starts a process per file. */
    reader?: DocumentSource;
}

/** get_attachment with its two helpers injectable (docs/mcp/plan.md A7): tests have neither Electron nor its processes. */
export function makeGetAttachmentTool({ resizer = nativeImageResizer, reader }: AttachmentOptions = {}): McpTool {
    return defineTool({
        name: 'get_attachment',
        title: () => tr('Xem tệp đính kèm'),
        description:
            'Open a file: one attached to a message (account_id, thread_id, message_id) or one the shop keeps in Deplao (file_id from '
            + 'list_quick_replies). Pictures come back as images (at most 1568 px). PDF, Word, Excel and text files come back as text, '
            + 'pages of a scanned PDF as images. A long file comes in parts: call again with text_offset = next_offset. '
            + 'Other files (video, voice, zip) return only name, type and size.',
        toolset: 'chat',
        access: 'read',
        scopes: ['media:read'],
        annotations: READ_ANNOTATIONS,
        input: getAttachmentInput,
        output: getAttachmentOutput,
        async run(args, ctx) {
            const saved = args.file_id ? parseFileId(args.file_id) : null;
            const file = await openFile(args, saved, ctx);
            const name = shortName(file.name) || 'file';
            const { bytes, size } = file;
            const sniffed = bytes ? sniffMedia(bytes.subarray(0, 32)) : null;
            const mime = sniffed && !/^(?:image|video|audio)\//.test(file.mime) ? sniffed.mime : file.mime;

            const show = async (): Promise<Shown> => {
                const where = saved ? 'Tell the user to open it in Deplao.' : 'Tell the user it is in the conversation in Deplao.';
                const nothing = (why = 'This kind of file cannot be shown here.'): Shown => ({ kind: 'file', notes: [`${why} ${where}`] });
                if (!bytes) return nothing();
                if (mime.startsWith('image/')) return showPicture(resizer, bytes, mime);
                const isText = looksLikeText(bytes, mime, file.name);
                if (documentContainer(bytes)) {
                    const documents = reader ?? documentReader();
                    const draw: Draw = numbers => drawPages(documents, resizer, bytes, numbers, ctx.signal);
                    try {
                        const document = await documents.text(bytes, ctx.signal);
                        return await (document.pictures ? showWithPictures(document, document.pictures, args, draw) : showPages(document, args, draw));
                    } catch (err) {
                        if (!(err instanceof DocumentError) || ctx.signal.aborted) throw err;
                        if (!isText) return nothing(PROBLEMS[err.code]);
                    }
                }
                return isText ? showTextFile(bytes, args) : nothing();
            };

            const shown = await show();
            const notes = (shown.notes ?? []).slice(0, MAX_NOTES);
            return finish({
                text: renderSections([
                    saved ? `File ${args.file_id}:` : `Attachment of message ${args.message_id}${args.index > 0 ? `, index ${args.index}` : ''}:`,
                    // The file name was written by whoever sent the file: it travels inside an untrusted block like every other name
                    block('attachment', `${name}, ${mime}, ${formatBytes(size)}`),
                    ...(shown.sections ?? []),
                    ...notes,
                ]),
                data: {
                    ...(saved ? { file_id: args.file_id } : { message_id: args.message_id, index: args.index }),
                    kind: shown.kind,
                    name,
                    mime_type: mime,
                    size_bytes: size,
                    ...shown.facts,
                    ...(notes.length > 0 ? { notes } : {}),
                },
                extra: (shown.images ?? []).map(({ data, mimeType }) => ({ type: 'image' as const, data: Buffer.from(data).toString('base64'), mimeType })),
                ...(saved && 'quickReply' in saved ? { audit: { accountId: saved.quickReply.accountId } } : {}),
            });
        },
    });
}

export const getAttachmentTool = makeGetAttachmentTool();
