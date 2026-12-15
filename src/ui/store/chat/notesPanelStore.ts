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

/** A dialog request older than this is dropped (the panel could not open for it). */
export const COMPOSER_REQUEST_TTL_MS = 10_000;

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
  /** Bumped to give the focus back to the text of an open new-note dialog. */
  focusTick: number;
  /**
   * New-note dialog asked for ("Thêm vào ghi chú hội thoại", the multi-select bar): its draft key and when. It stays here until the
   * panel of that conversation takes it, so it also opens when the panel was closed and mounts after the request.
   */
  composerRequest: { key: string; at: number } | null;
  updateDraft: (key: string, update: (draft: NoteDraft) => NoteDraft) => void;
  clearDraft: (key: string) => void;
  addPendingImages: (key: string, delta: number) => void;
  /** Opens the new-note dialog of a conversation (or focuses it when already open). */
  requestComposer: (key: string) => void;
  /** The panel of `key` takes the request: true when its dialog should open. */
  takeComposerRequest: (key: string, now?: number) => boolean;
}

export const useNotesPanelStore = create<NotesPanelState>((set, get) => ({
  drafts: {},
  pendingImages: {},
  focusTick: 0,
  composerRequest: null,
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
  requestComposer: key => set(state => ({ focusTick: state.focusTick + 1, composerRequest: { key, at: Date.now() } })),
  takeComposerRequest: (key, now = Date.now()) => {
    const request = get().composerRequest;
    if (!request || request.key !== key) return false;
    set({ composerRequest: null });
    return now - request.at <= COMPOSER_REQUEST_TTL_MS;
  },
}));
