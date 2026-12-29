/**
 * Rich composer drafts PER conversation for the current session: attached images (pasted, dropped, library, quick message),
 * @mentions, and Zalo formatting ranges. Complements `chatStore.drafts` (plain text persisted in SQLite) and `replyDrafts.ts`
 * (quoted reply message) so switching between conversations or accounts keeps the full unfinished message intact.
 */
import type { ClipboardImage } from '@/components/chat/composer/ClipboardImageStrip';
import { resolveMovedThread } from '@/lib/chat/conversations/movedThreadIds';
import { tr } from '../../../../shared/i18n';

export interface DraftMention {
  uid: string;
  pos: number;
  len: number;
  text: string;
}

export interface DraftFormatRange {
  start: number;
  len: number;
  st: string;
}

export interface ComposerDraftContent {
  images: ClipboardImage[];
  mentions: DraftMention[];
  fmtRanges: DraftFormatRange[];
}

export const EMPTY_COMPOSER_DRAFT: ComposerDraftContent = {
  images: [],
  mentions: [],
  fmtRanges: [],
};

const drafts = new Map<string, ComposerDraftContent>();
const draftUpdatedAt = new Map<string, number>();
const listeners = new Set<() => void>();
let version = 0;

function emitChange(): void {
  version += 1;
  for (const listener of listeners) listener();
}

export function subscribeComposerDrafts(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getComposerDraftVersion(): number {
  return version;
}

/** Label shown in the conversation list draft preview (e.g. "[Hình ảnh]" or "[2 hình ảnh]"). */
export function formatComposerDraftMediaLabel(draft: ComposerDraftContent | null | undefined): string {
  const imageCount = draft?.images.length || 0;
  if (imageCount === 1) return tr('[Hình ảnh]');
  if (imageCount > 1) return tr('[{{count}} hình ảnh]', { count: imageCount });
  return '';
}

/**
 * Merge text drafts (from chatStore / SQLite) with in-memory media drafts so the conversation list
 * displays previews like "Chưa gửi: [Hình ảnh] zxc" or "Chưa gửi: [Hình ảnh]" and sorts image-only
 * drafts to the top. Returns the original object references when no media draft is present.
 */
export function mergeDraftsWithComposerMedia(
  textDrafts: Record<string, string>,
  textTimestamps: Record<string, number>,
): { drafts: Record<string, string>; timestamps: Record<string, number> } {
  if (drafts.size === 0) return { drafts: textDrafts, timestamps: textTimestamps };
  let mergedDrafts: Record<string, string> | null = null;
  let mergedTimestamps: Record<string, number> | null = null;
  for (const [key, entry] of drafts) {
    const label = formatComposerDraftMediaLabel(entry);
    if (!label) continue;
    if (!mergedDrafts) mergedDrafts = { ...textDrafts };
    if (!mergedTimestamps) mergedTimestamps = { ...textTimestamps };
    const text = textDrafts[key] || '';
    mergedDrafts[key] = text ? `${label} ${text}` : label;
    const mediaTs = draftUpdatedAt.get(key) || 0;
    if (mediaTs > (mergedTimestamps[key] || 0)) mergedTimestamps[key] = mediaTs;
  }
  if (!mergedDrafts || !mergedTimestamps) return { drafts: textDrafts, timestamps: textTimestamps };
  return { drafts: mergedDrafts, timestamps: mergedTimestamps };
}

/** Key: account + draft thread id (comments & private replies already carry their own suffix in draftThreadId). */
export function composerDraftKey(accountId: string | null | undefined, threadId: string | null | undefined): string {
  if (!accountId || !threadId) return '';
  return `${accountId}_${threadId}`;
}

export function cleanDraftText(text: string | null | undefined): string {
  return String(text ?? '').replace(/\u200B/g, '').trim();
}

/**
 * Resolve the text to save when leaving a conversation. When the editor DOM is detached (e.g. switching to an account
 * with no open thread, a read-only channel, or unmounting), `domText` is null — fall back to the last tracked text
 * instead of treating it as empty and wiping the saved draft.
 */
export function resolveTextToSave(domText: string | null | undefined, fallbackText: string | null | undefined): string {
  return domText != null ? cleanDraftText(domText) : cleanDraftText(fallbackText);
}

export function hasComposerDraftContent(draft: ComposerDraftContent | null | undefined): boolean {
  if (!draft) return false;
  return draft.images.length > 0 || draft.mentions.length > 0 || draft.fmtRanges.length > 0;
}

/** Save the rich draft of a conversation (empty content deletes the entry). */
export function saveComposerDraft(key: string, draft: ComposerDraftContent | null | undefined): void {
  if (!key) return;
  if (!hasComposerDraftContent(draft)) {
    if (!drafts.has(key)) return;
    drafts.delete(key);
    draftUpdatedAt.delete(key);
    emitChange();
    return;
  }
  drafts.set(key, {
    images: [...draft!.images],
    mentions: [...draft!.mentions],
    fmtRanges: [...draft!.fmtRanges],
  });
  draftUpdatedAt.set(key, Date.now());
  emitChange();
}

/** Retrieve the saved rich draft for a conversation (returns shallow copies). */
export function getComposerDraft(key: string): ComposerDraftContent {
  const saved = key ? drafts.get(key) : undefined;
  if (!saved) return { images: [], mentions: [], fmtRanges: [] };
  return {
    images: [...saved.images],
    mentions: [...saved.mentions],
    fmtRanges: [...saved.fmtRanges],
  };
}

export function clearComposerDraft(key: string): void {
  if (!key || !drafts.has(key)) return;
  drafts.delete(key);
  draftUpdatedAt.delete(key);
  emitChange();
}

/** Save on leave/unmount; if the conversation was renamed (WhatsApp LID merge), store under the new id without erasing a non-empty draft there. */
export function leaveComposerDraft(
  accountId: string | null | undefined,
  threadId: string | null | undefined,
  draft: ComposerDraftContent | null | undefined,
): void {
  if (!accountId || !threadId) return;
  const now = resolveMovedThread(accountId, threadId);
  if (now !== threadId && !hasComposerDraftContent(draft)) return;
  saveComposerDraft(composerDraftKey(accountId, now), draft);
}

/** Move a saved rich draft when a conversation id changes (WhatsApp phone -> LID merge). Keeps destination if it already has content. */
export function moveComposerDraft(accountId: string, from: string, to: string): void {
  if (!accountId || !from || !to || from === to) return;
  const oldKey = composerDraftKey(accountId, from);
  const newKey = composerDraftKey(accountId, to);
  const saved = drafts.get(oldKey);
  if (!saved) return;
  const ts = draftUpdatedAt.get(oldKey) || Date.now();
  drafts.delete(oldKey);
  draftUpdatedAt.delete(oldKey);
  if (!hasComposerDraftContent(drafts.get(newKey))) {
    drafts.set(newKey, saved);
    draftUpdatedAt.set(newKey, ts);
  }
  emitChange();
}

/** Restore images at the front of a conversation's draft (e.g. send failed after switching away). */
export function prependComposerDraftImages(key: string, images: ClipboardImage[]): void {
  if (!key || images.length === 0) return;
  const current = getComposerDraft(key);
  saveComposerDraft(key, {
    ...current,
    images: [...images, ...current.images],
  });
}

/** Append images to a conversation's draft (e.g. async paste/drop completed after switching away). */
export function appendComposerDraftImages(key: string, images: ClipboardImage[]): void {
  if (!key || images.length === 0) return;
  const current = getComposerDraft(key);
  saveComposerDraft(key, {
    ...current,
    images: [...current.images, ...images],
  });
}

/** Workspace change: drop all cached rich drafts from the old workspace. */
export function clearComposerDrafts(): void {
  if (drafts.size === 0) return;
  drafts.clear();
  draftUpdatedAt.clear();
  emitChange();
}
