/**
 * Drafts of the conversation notes panel (components/chat/notes), one per conversation, in memory only: closing the panel or
 * opening another conversation keeps what was typed, pasted or added from messages until it is saved.
 *
 * Images not saved yet are Blobs with an object URL for the preview; the URL is revoked when the image leaves the draft.
 */
import { create } from 'zustand';
import type { NoteAttachment } from '../../../shared/crm/noteAttachments';

export interface PendingNoteImage {
  key: string;
  blob: Blob;
  /** Object URL of the blob (preview). */
  url: string;
  name?: string;
  width?: number;
  height?: number;
}

export interface NoteDraft {
  text: string;
  /** Saved attachments the draft keeps: quoted messages (composer); the note's images and quotes (editing a note). */
  kept: NoteAttachment[];
  /** Images added and not saved yet. */
  images: PendingNoteImage[];
}

export const EMPTY_NOTE_DRAFT: NoteDraft = Object.freeze({ text: '', kept: [], images: [] }) as NoteDraft;

export function noteDraftKey(accountId: string, threadId: string): string {
  return `${accountId}\u0000${threadId}`;
}

export function isNoteDraftEmpty(draft: NoteDraft): boolean {
  return !draft.text.trim() && draft.kept.length === 0 && draft.images.length === 0;
}

/** Revokes the previews of images that are in `before` and no longer in `after`. */
export function releaseDroppedImages(before: readonly PendingNoteImage[], after: readonly PendingNoteImage[]): void {
  if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return;
  const still = new Set(after.map(image => image.key));
  for (const image of before) if (!still.has(image.key)) URL.revokeObjectURL(image.url);
}

interface NotesPanelState {
  drafts: Record<string, NoteDraft>;
  /** Photos still being read from messages, per draft (the composer shows that images are coming). */
  pendingImages: Record<string, number>;
  /** Bumped to ask the panel composer for the focus ("Thêm vào ghi chú hội thoại"). */
  focusTick: number;
  updateDraft: (key: string, update: (draft: NoteDraft) => NoteDraft) => void;
  clearDraft: (key: string) => void;
  addPendingImages: (key: string, delta: number) => void;
  requestFocus: () => void;
}

export const useNotesPanelStore = create<NotesPanelState>((set, get) => ({
  drafts: {},
  pendingImages: {},
  focusTick: 0,
  updateDraft: (key, update) => {
    const before = get().drafts[key] || EMPTY_NOTE_DRAFT;
    const after = update(before);
    if (after === before) return;
    releaseDroppedImages(before.images, after.images);
    set(state => ({ drafts: { ...state.drafts, [key]: after } }));
  },
  clearDraft: (key) => {
    const before = get().drafts[key];
    if (!before) return;
    releaseDroppedImages(before.images, []);
    set((state) => {
      const drafts = { ...state.drafts };
      delete drafts[key];
      return { drafts };
    });
  },
  addPendingImages: (key, delta) => set((state) => {
    const next = Math.max(0, (state.pendingImages[key] || 0) + delta);
    const pendingImages = { ...state.pendingImages };
    if (next) pendingImages[key] = next;
    else delete pendingImages[key];
    return { pendingImages };
  }),
  requestFocus: () => set(state => ({ focusTick: state.focusTick + 1 })),
}));
