/**
 * Editor of a conversation note: the composer at the bottom of the notes panel and the inline editor of a note.
 * Text (Ctrl+Enter saves), images by Ctrl+V, the image button or a drop on the panel, quoted messages from the chat.
 */
import React from 'react';
import { Spinner } from '@/components/common/PageLoading';
import { ImageIcon } from '@/components/common/icons';
import { noteImageUrl } from '@/lib/chat/notes/noteImageUrl';
import { acceptNoteImages, imageFilesFromClipboard, toPendingNoteImage } from '@/lib/chat/notes/noteImageInput';
import { isNoteDraftEmpty, type NoteDraft } from '@/store/chat/notesPanelStore';
import { useAppStore } from '@/store/app/appStore';
import { noteImages, noteQuotes, type NoteAttachment } from '../../../../shared/crm/noteAttachments';
import { NoteImageThumb, NoteQuoteBlock } from './NoteAttachmentsView';
import { tr } from '../../../../shared/i18n';
import { scalePx } from '@/lib/app/uiScale';

const MAX_TEXTAREA_PX = 220;

/** Adds Blobs (pasted, dropped, picked) to a draft, within the size and count limits of a note. */
export async function addImagesToDraft(
  incoming: ReadonlyArray<{ blob: Blob; name?: string }>,
  draft: NoteDraft,
  onChange: (update: (draft: NoteDraft) => NoteDraft) => void,
): Promise<void> {
  const already = draft.images.length + noteImages(draft.kept).length;
  const { accepted, skipped } = acceptNoteImages(incoming, already);
  if (skipped) useAppStore.getState().showNotification(skipped, 'info');
  if (!accepted.length) return;
  const images = await Promise.all(accepted.map(item => toPendingNoteImage(item.blob, item.name)));
  onChange(current => ({ ...current, images: [...current.images, ...images] }));
}

/** Pasted pictures come as "image.png": not a name worth keeping. */
function pastedName(file: File): string | undefined {
  return file.name && !/^image\.\w+$/i.test(file.name) ? file.name : undefined;
}

export interface NoteEditorProps {
  draft: NoteDraft;
  onChange: (update: (draft: NoteDraft) => NoteDraft) => void;
  onSubmit: () => void;
  onCancel?: () => void;
  saving?: boolean;
  /** Photos still being read from messages for this draft. */
  pendingImages?: number;
  placeholder: string;
  submitLabel: string;
  zaloId: string;
  variant: 'composer' | 'inline';
  autoFocus?: boolean;
  /** Changes when the panel asks for the focus (a message was just added). */
  focusTick?: number;
}

export default function NoteEditor({
  draft, onChange, onSubmit, onCancel, saving = false, pendingImages = 0, placeholder, submitLabel, zaloId, variant, autoFocus, focusTick,
}: NoteEditorProps) {
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const fileRef = React.useRef<HTMLInputElement>(null);
  const quotes = noteQuotes(draft.kept);
  const keptImages = noteImages(draft.kept);
  const canSubmit = !saving && pendingImages === 0 && !isNoteDraftEmpty(draft);

  React.useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, scalePx(MAX_TEXTAREA_PX))}px`;
  }, [draft.text]);

  React.useEffect(() => {
    if (!autoFocus && !focusTick) return;
    const el = textareaRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, [autoFocus, focusTick]);

  const removeKept = (item: NoteAttachment) => onChange(current => ({ ...current, kept: current.kept.filter(entry => entry !== item) }));
  const removePending = (key: string) => onChange(current => ({ ...current, images: current.images.filter(image => image.key !== key) }));

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = imageFilesFromClipboard(e.clipboardData);
    if (!files.length) return;
    // The chat composer takes every image pasted anywhere in the window: this one is for the note
    e.stopPropagation();
    if (!e.clipboardData.getData('text/plain')) e.preventDefault();
    void addImagesToDraft(files.map(file => ({ blob: file, name: pastedName(file) })), draft, onChange);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      e.stopPropagation();
      if (canSubmit) onSubmit();
      return;
    }
    if (e.key === 'Escape' && onCancel) {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    }
  };

  const pickFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length) void addImagesToDraft(files.map(file => ({ blob: file, name: file.name || undefined })), draft, onChange);
  };

  const inline = variant === 'inline';
  const hasThumbs = keptImages.length > 0 || draft.images.length > 0 || pendingImages > 0;

  return (
    <div className="space-y-2">
      {quotes.length > 0 && (
        <div className={`space-y-1.5 overflow-y-auto pr-0.5 ${inline ? '' : 'max-h-40'}`}>
          {quotes.map((quote, index) => (
            <NoteQuoteBlock key={`${quote.msgId || 'q'}-${index}`} quote={quote} compact={!inline} onRemove={() => removeKept(quote)} />
          ))}
        </div>
      )}
      {hasThumbs && (
        <div className="flex flex-wrap gap-2 pt-1.5">
          {keptImages.map((image, index) => (
            <NoteImageThumb key={`${image.path}-${index}`} src={noteImageUrl(image.path, zaloId)} alt={image.name || tr('Ảnh ghi chú')}
              onRemove={() => removeKept(image)} />
          ))}
          {draft.images.map(image => (
            <NoteImageThumb key={image.key} src={image.url} alt={image.name || tr('Ảnh ghi chú')} onRemove={() => removePending(image.key)} />
          ))}
          {pendingImages > 0 && (
            <div className="flex h-14 w-14 items-center justify-center rounded-md bg-muted text-muted-foreground" title={tr('Đang thêm ảnh…')}>
              <Spinner size={4} />
            </div>
          )}
        </div>
      )}
      <div className={`rounded-xl border bg-background transition-colors focus-within:border-primary/60 ${inline ? 'border-border' : 'border-input'}`}>
        <textarea
          ref={textareaRef}
          value={draft.text}
          onChange={e => { const text = e.target.value; onChange(current => ({ ...current, text })); }}
          onPaste={handlePaste}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          rows={inline ? 3 : 2}
          className="block w-full resize-none bg-transparent px-3 pb-1 pt-2.5 text-sm leading-relaxed text-foreground placeholder-subtle-foreground focus:outline-none"
        />
        <div className="flex items-center gap-1 px-1.5 pb-1.5">
          <button type="button" onClick={() => fileRef.current?.click()} title={tr('Thêm ảnh (hoặc dán Ctrl+V)')}
            aria-label={tr('Thêm ảnh')}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground press-sm">
            <ImageIcon className="h-[1.125rem] w-[1.125rem]" />
          </button>
          <input ref={fileRef} type="file" accept="image/*" multiple className="hidden" onChange={pickFiles} />
          <span className="ml-auto text-11 text-subtle-foreground">Ctrl+Enter</span>
          {onCancel && (
            <button type="button" onClick={onCancel}
              className="h-8 rounded-lg px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground press">
              {tr('Huỷ')}
            </button>
          )}
          <button type="button" onClick={onSubmit} disabled={!canSubmit}
            className="flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary-hover disabled:opacity-50 press">
            {saving && <Spinner size={3} />}
            {submitLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
