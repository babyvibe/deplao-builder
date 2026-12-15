/**
 * Conversation notes panel: order, day groups, search and short text of the notes (pure, tested).
 *
 * Newest first: the latest note at the top, one day label per day ("Hôm nay", "Hôm qua", "5 ngày trước, 11-10": the same
 * labels as the message list).
 */
import type { CRMNote } from '@/store/crm/crmStore';
import { formatDaySeparator } from '@/lib/chat/messages/messageParser';
import { foldSearchText } from '../../../../shared/chat/searchFold';
import { noteImages, noteQuotes, parseNoteAttachments } from '../../../../shared/crm/noteAttachments';
import { tr } from '../../../../shared/i18n';

/** An edit later than this after creation shows "đã sửa". */
export const NOTE_EDITED_AFTER_MS = 60_000;

export interface NoteDayGroup {
  /** Local calendar day, "2026-12-09". */
  key: string;
  label: string;
  notes: CRMNote[];
}

/** When the note was written (old rows without created_at fall back to the last edit). */
export function noteTime(note: Pick<CRMNote, 'created_at' | 'updated_at'>): number {
  return Number(note.created_at) || Number(note.updated_at) || 0;
}

/** Newest first; same time → the later id first. */
export function sortNotesNewestFirst(notes: readonly CRMNote[]): CRMNote[] {
  return [...notes].sort((a, b) => noteTime(b) - noteTime(a) || (Number(b.id) || 0) - (Number(a.id) || 0));
}

function localDayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Notes (any order) → day groups, newest day first, notes newest first inside a day; notes without a time come last. */
export function groupNotesByDay(notes: readonly CRMNote[], now: Date = new Date()): NoteDayGroup[] {
  const groups: NoteDayGroup[] = [];
  for (const note of sortNotesNewestFirst(notes)) {
    const ts = noteTime(note);
    const key = ts ? localDayKey(ts) : 'unknown';
    const last = groups[groups.length - 1];
    if (last && last.key === key) {
      last.notes.push(note);
    } else {
      groups.push({ key, label: ts ? formatDaySeparator(ts, now) : tr('Không rõ ngày'), notes: [note] });
    }
  }
  return groups;
}

export function isNoteEdited(note: Pick<CRMNote, 'created_at' | 'updated_at'>): boolean {
  const created = Number(note.created_at) || 0;
  const updated = Number(note.updated_at) || 0;
  return created > 0 && updated - created > NOTE_EDITED_AFTER_MS;
}

/** Everything a search can match: the text, quoted messages (sender + text) and image names. */
export function noteSearchText(note: Pick<CRMNote, 'content' | 'attachments'>): string {
  const attachments = parseNoteAttachments(note.attachments);
  const parts = [note.content || ''];
  for (const quote of noteQuotes(attachments)) parts.push(quote.sender, quote.text);
  for (const image of noteImages(attachments)) if (image.name) parts.push(image.name);
  return parts.join('\n');
}

/** Notes containing every word of the query, accents and case ignored ("giao hang" finds "Giao hàng"). Empty query → all. */
export function filterNotes(notes: readonly CRMNote[], query: string): CRMNote[] {
  const words = foldSearchText(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [...notes];
  return notes.filter((note) => {
    const haystack = foldSearchText(noteSearchText(note));
    return words.every(word => haystack.includes(word));
  });
}

/** One-line text of a note for compact lists: its text, else the first quoted message, else "N ảnh". */
export function noteSummary(note: Pick<CRMNote, 'content' | 'attachments'>): string {
  const text = (note.content || '').trim();
  if (text) return text;
  const attachments = parseNoteAttachments(note.attachments);
  const quote = noteQuotes(attachments).find(item => item.text.trim());
  if (quote) return quote.sender ? `${quote.sender}: ${quote.text.trim()}` : quote.text.trim();
  const images = noteImages(attachments).length;
  return images ? tr('{{count}} ảnh', { count: images }) : '';
}

/** Text a note copies to the clipboard: quoted messages ("Tên: nội dung") then the note text. */
export function noteClipboardText(note: Pick<CRMNote, 'content' | 'attachments'>): string {
  const lines: string[] = [];
  for (const quote of noteQuotes(parseNoteAttachments(note.attachments))) {
    const text = quote.text.trim();
    if (text) lines.push(quote.sender ? `${quote.sender}: ${text}` : text);
  }
  const content = (note.content || '').trim();
  if (content) lines.push(content);
  return lines.join('\n');
}
