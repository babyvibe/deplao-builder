/**
 * assistantFileText.ts: read the text of a knowledge file for an AI assistant.
 *
 * Plain text formats are decoded directly in memory. PDF, Word, Excel and other
 * documents go through documentReader(), which runs in a separate process with
 * a timeout and memory limit. Never import readDocument / pdfText / sheetText /
 * wordText into the main process.
 */
import * as fs from 'fs';
import * as path from 'path';
import { tr } from '../../shared/i18n';
import {
  KNOWLEDGE_FILE_CUT_MARKER,
  KNOWLEDGE_FILE_MAX_CHARS,
} from '../../shared/ai/knowledgeFile';
import { decodeText } from '../file/documentText/decodeText';
import { documentReader, type DocumentReader } from '../file/documentText/DocumentReader';
import { DocumentError, type DocumentErrorCode } from '../file/documentText/types';

export const AI_FILE_MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
export { KNOWLEDGE_FILE_MAX_CHARS as AI_FILE_MAX_TEXT_CHARS, KNOWLEDGE_FILE_CUT_MARKER };

export const PLAIN_TEXT_EXTS = new Set([
  '.txt', '.md', '.csv', '.tsv', '.json', '.log', '.yml', '.yaml',
]);

export type AssistantFileProblem = DocumentErrorCode | 'EMPTY' | 'NO_TEXT' | 'STRANGE_FONT';

export type AssistantFileReadResult =
  | {
      ok: true;
      text: string;
      chars: number;
      cut: boolean;
      unreadPages?: number[];
      hiddenLeftOut?: true;
    }
  | {
      ok: false;
      problem: AssistantFileProblem;
    };

export interface ReadAssistantFileDeps {
  reader?: Pick<DocumentReader, 'text'>;
  stat?: (filePath: string) => Promise<{ size: number }>;
  readFile?: (filePath: string) => Promise<Buffer>;
}

/** One plain Vietnamese sentence telling the user what went wrong and what to do. */
export function assistantFileProblemMessage(problem: AssistantFileProblem): string {
  switch (problem) {
    case 'EMPTY':
      return tr('File này trống. Hãy kiểm tra lại nội dung trước khi tải lên.');
    case 'NO_TEXT':
      return tr('File này là bản scan hoặc ảnh nên không có chữ để đọc. Hãy dùng bản PDF có chữ hoặc chép nội dung sang file Word, TXT.');
    case 'STRANGE_FONT':
      return tr('PDF này dùng phông chữ lạ nên không đọc được chữ. Hãy tải lên file gốc (Word, Excel) hoặc gõ lại nội dung vào file Word, TXT.');
    case 'PASSWORD':
      return tr('File đang đặt mật khẩu nên chưa đọc được. Hãy gỡ mật khẩu rồi tải lên lại.');
    case 'BROKEN':
      return tr('File bị hỏng hoặc không mở được. Hãy mở lại bằng phần mềm gốc, lưu thành file mới rồi tải lên.');
    case 'TOO_LARGE':
      return tr('File quá lớn để đọc (tối đa 20 MB hoặc nội dung bên trong quá nặng). Hãy chia nhỏ hoặc rút gọn file rồi tải lên lại.');
    case 'TIMEOUT':
      return tr('Đọc file mất quá lâu nên đã dừng lại. Hãy chia nhỏ file rồi tải lên lại.');
    case 'UNSUPPORTED':
    default:
      return tr('Định dạng file này chưa được hỗ trợ. Hãy chuyển sang PDF, Word, Excel, TXT hoặc CSV rồi tải lên lại.');
  }
}

/** Same rule as attachment.ts looksLikeText: no NUL byte unless UTF-16 BOM. */
export function looksLikeTextBytes(bytes: Buffer): boolean {
  const utf16 =
    (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) ||
    (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff);
  return utf16 || !bytes.includes(0);
}

const SCAN_STAMP_RE = /cam\s?scanner|scanned (by|with|using|from)|quét (bằng|bởi|từ)/i;

/** Remove structural marker lines added by DocumentReader and short stamps printed by scanning apps. */
export function stripReaderMarkers(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return false;
      if (/^\[Page \d+\](?:\s*\(.*\))?$/i.test(trimmed)) return false;
      if (/^\[Sheet \d+:[^\]]*\]\s*\d+\s*rows?\s*x\s*\d+\s*columns?$/i.test(trimmed)) return false;
      if (trimmed.length <= 60 && SCAN_STAMP_RE.test(trimmed)) return false;
      return true;
    })
    .join('\n');
}

/**
 * Keep at most `maxChars` characters: cut at a line end in the last 5%,
 * otherwise at a space in the last 5%, otherwise at `maxChars` without
 * splitting a UTF-16 surrogate pair.
 */
export function trimAtLineEnd(text: string, maxChars: number = KNOWLEDGE_FILE_MAX_CHARS): { text: string; cut: boolean } {
  if (text.length <= maxChars) return { text, cut: false };
  const floor = Math.floor(maxChars * 0.95);
  const slice = text.slice(0, maxChars);

  const lastNewline = slice.lastIndexOf('\n');
  if (lastNewline >= floor) {
    return { text: slice.slice(0, lastNewline).trimEnd(), cut: true };
  }

  const lastSpace = Math.max(slice.lastIndexOf(' '), slice.lastIndexOf('\t'));
  if (lastSpace >= floor) {
    return { text: slice.slice(0, lastSpace).trimEnd(), cut: true };
  }

  let end = maxChars;
  if (end > 0) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return { text: text.slice(0, end), cut: true };
}

function finalizeText(
  raw: string,
  opts: { forceCut?: boolean; unreadPages?: number[]; hiddenLeftOut?: true } = {},
): AssistantFileReadResult {
  const trimmed = trimAtLineEnd(raw, KNOWLEDGE_FILE_MAX_CHARS);
  const cut = trimmed.cut || !!opts.forceCut;
  const stored = cut ? `${trimmed.text}\n${KNOWLEDGE_FILE_CUT_MARKER}` : trimmed.text;
  return {
    ok: true,
    text: stored,
    chars: trimmed.text.length,
    cut,
    ...(opts.unreadPages && opts.unreadPages.length > 0 ? { unreadPages: opts.unreadPages } : {}),
    ...(opts.hiddenLeftOut ? { hiddenLeftOut: true } : {}),
  };
}

function finalizePlainText(bytes: Buffer): AssistantFileReadResult {
  const normalized = decodeText(bytes).replace(/\r\n?/g, '\n').trim();
  if (!normalized) return { ok: false, problem: 'EMPTY' };
  return finalizeText(normalized);
}

export async function readAssistantFile(
  filePath: string,
  fileName: string,
  deps: ReadAssistantFileDeps = {},
): Promise<AssistantFileReadResult> {
  const statFn = deps.stat ?? fs.promises.stat;
  const readFileFn = deps.readFile ?? fs.promises.readFile;

  const stat = await statFn(filePath);
  if (stat.size > AI_FILE_MAX_UPLOAD_BYTES) return { ok: false, problem: 'TOO_LARGE' };
  if (stat.size === 0) return { ok: false, problem: 'EMPTY' };

  const bytes = await readFileFn(filePath);
  if (bytes.length > AI_FILE_MAX_UPLOAD_BYTES) return { ok: false, problem: 'TOO_LARGE' };
  if (bytes.length === 0) return { ok: false, problem: 'EMPTY' };

  const ext = path.extname(fileName || filePath).toLowerCase();
  if (PLAIN_TEXT_EXTS.has(ext)) {
    return finalizePlainText(bytes);
  }

  const reader = deps.reader ?? documentReader();
  let doc;
  try {
    doc = await reader.text(bytes);
  } catch (err) {
    if (err instanceof DocumentError) {
      if (err.code === 'UNSUPPORTED' && looksLikeTextBytes(bytes)) {
        return finalizePlainText(bytes);
      }
      return { ok: false, problem: err.code };
    }
    return { ok: false, problem: 'BROKEN' };
  }

  if (doc?.missing?.letters) {
    return { ok: false, problem: 'STRANGE_FONT' };
  }

  const rawText = (doc?.text ?? '').replace(/\r\n?/g, '\n').trim();
  if (!rawText || !stripReaderMarkers(rawText).trim()) {
    const canBeScan = doc?.format === 'pdf' || (doc?.format === 'word' && (doc?.pictures ?? 0) > 0);
    return { ok: false, problem: canBeScan ? 'NO_TEXT' : 'EMPTY' };
  }

  const unreadPages = doc.missing?.pages && doc.missing.pages.length > 0 ? [...doc.missing.pages] : undefined;
  return finalizeText(rawText, {
    forceCut: !!doc.missing?.rest,
    unreadPages,
    ...(doc.missing?.hidden ? { hiddenLeftOut: true } : {}),
  });
}
