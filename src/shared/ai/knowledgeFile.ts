/**
 * knowledgeFile.ts: shared limit and cut-marker helpers for AI assistant knowledge files.
 * Used by both the main process (reading, repair) and the renderer (row status display).
 */
import { tr } from '../i18n';

export const KNOWLEDGE_FILE_MAX_CHARS = 100_000;

/** Appended as the last line when a knowledge file is trimmed, so the AI and the UI both know it is incomplete. */
export const KNOWLEDGE_FILE_CUT_MARKER = '[The file goes on: only its beginning is kept here]';

export function isKnowledgeTextCut(text: string | null | undefined): boolean {
  if (!text) return false;
  return text.trimEnd().endsWith(KNOWLEDGE_FILE_CUT_MARKER);
}

/** Character count of the readable content, excluding the cut marker line. */
export function knowledgeTextCharCount(text: string | null | undefined): number {
  const trimmed = (text ?? '').trim();
  if (!trimmed) return 0;
  if (trimmed.endsWith(KNOWLEDGE_FILE_CUT_MARKER)) {
    return trimmed.slice(0, trimmed.length - KNOWLEDGE_FILE_CUT_MARKER.length).trimEnd().length;
  }
  return trimmed.length;
}

/** Format page numbers as compact ranges, e.g. [1, 2, 3, 7] -> "1-3, 7". */
export function pageRanges(numbers: readonly number[]): string {
  const sorted = [...new Set(numbers.filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
  if (sorted.length === 0) return '';
  const parts: string[] = [];
  let start = sorted[0];
  let end = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    const n = sorted[i];
    if (n === end + 1) {
      end = n;
    } else {
      parts.push(start === end ? `${start}` : `${start}-${end}`);
      start = n;
      end = n;
    }
  }
  parts.push(start === end ? `${start}` : `${start}-${end}`);
  return parts.join(', ');
}

export interface UploadNote {
  kind: 'error' | 'warning';
  text: string;
}

export interface KnowledgeUploadOutcome {
  name: string;
  success?: boolean;
  error?: string;
  cut?: boolean;
  unreadPages?: number[];
  hiddenLeftOut?: boolean;
}

/** Build persistent notes (refused files first, then warnings) from upload results. */
export function summarizeKnowledgeUploads(outcomes: readonly KnowledgeUploadOutcome[]): {
  notes: UploadNote[];
  failed: string[];
  warnings: string[];
} {
  const failed: string[] = [];
  const warnings: string[] = [];
  for (const item of outcomes) {
    if (!item.success) {
      failed.push(`${item.name}: ${item.error || tr('không tải lên được')}`);
      continue;
    }
    if (Array.isArray(item.unreadPages) && item.unreadPages.length > 0) {
      warnings.push(
        tr('{{name}}: chữ nằm trong ảnh ở trang {{pages}} không đọc được', {
          name: item.name,
          pages: pageRanges(item.unreadPages),
        }),
      );
    }
    if (item.hiddenLeftOut) {
      warnings.push(
        tr('{{name}}: đã bỏ qua sheet, cột hoặc dòng đang ẩn trong Excel', { name: item.name }),
      );
    }
    if (item.cut) {
      warnings.push(tr('{{name}}: file dài, trợ lý chỉ dùng phần đầu', { name: item.name }));
    }
  }
  const notes: UploadNote[] = [
    ...failed.map((text) => ({ kind: 'error' as const, text })),
    ...warnings.map((text) => ({ kind: 'warning' as const, text })),
  ];
  return { notes, failed, warnings };
}
