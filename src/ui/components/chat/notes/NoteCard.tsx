/**
 * One note in the notes panel: quoted messages, text (links clickable), images, time; copy / edit / delete on hover.
 * Delete asks once more on the same button (it turns red with "Xoá?") instead of a dialog.
 */
import React from 'react';
import { CopyIcon, EditIcon, TrashIcon } from '@/components/common/icons';
import { linkifyText } from '@/lib/chat/messages/messageParser';
import { isNoteEdited, noteClipboardText } from '@/lib/chat/notes/noteTimeline';
import type { CRMNote } from '@/store/crm/crmStore';
import { noteImages, noteQuotes, parseNoteAttachments, type NoteImageAttachment } from '../../../../shared/crm/noteAttachments';
import { NoteImageGrid, NoteQuoteBlock } from './NoteAttachmentsView';
import { dateTimeFormat, tr } from '../../../../shared/i18n';

const DELETE_CONFIRM_MS = 3000;

function IconButton({ title, onClick, danger = false, active = false, children }: {
  title: string;
  onClick: () => void;
  danger?: boolean;
  active?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button type="button" onClick={onClick} title={title} aria-label={title}
      className={`flex h-6 items-center gap-1 rounded-md px-1.5 text-11 font-medium transition-colors ${
        active ? 'bg-destructive text-destructive-foreground'
          : danger ? 'text-muted-foreground hover:bg-destructive/10 hover:text-destructive'
            : 'text-muted-foreground hover:bg-muted hover:text-foreground'
      } press`}>
      {children}
    </button>
  );
}

export interface NoteCardProps {
  note: CRMNote;
  zaloId: string;
  onEdit: () => void;
  onDelete: () => void;
  onCopy: (text: string) => void;
  onOpenImage: (images: NoteImageAttachment[], index: number) => void;
  onJumpToMessage: (msgId: string) => void;
  /** Highlight a note that was just saved. */
  fresh?: boolean;
}

function NoteCardImpl({ note, zaloId, onEdit, onDelete, onCopy, onOpenImage, onJumpToMessage, fresh = false }: NoteCardProps) {
  const attachments = React.useMemo(() => parseNoteAttachments(note.attachments), [note.attachments]);
  const images = noteImages(attachments);
  const quotes = noteQuotes(attachments);
  const text = (note.content || '').trim();
  const copyText = noteClipboardText(note);
  const [confirmDelete, setConfirmDelete] = React.useState(false);

  React.useEffect(() => {
    if (!confirmDelete) return;
    const timer = window.setTimeout(() => setConfirmDelete(false), DELETE_CONFIRM_MS);
    return () => window.clearTimeout(timer);
  }, [confirmDelete]);

  const created = Number(note.created_at) || Number(note.updated_at) || 0;
  const time = created ? dateTimeFormat({ hour: '2-digit', minute: '2-digit' }).format(new Date(created)) : '';
  const fullTime = created ? dateTimeFormat({ dateStyle: 'full', timeStyle: 'short' }).format(new Date(created)) : '';
  const edited = isNoteEdited(note);
  const editedTitle = edited ? dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' }).format(new Date(Number(note.updated_at))) : '';

  return (
    <article
      className={`group relative rounded-xl border px-3 pb-2 pt-2.5 transition-colors ${
        fresh ? 'border-primary/50 bg-primary/5' : 'border-border bg-background/70 hover:border-border-strong'
      }`}>
      {quotes.length > 0 && (
        <div className="mb-2 space-y-1.5">
          {quotes.map((quote, index) => (
            <NoteQuoteBlock key={`${quote.msgId || 'q'}-${index}`} quote={quote}
              onJump={quote.msgId ? () => onJumpToMessage(quote.msgId!) : undefined} />
          ))}
        </div>
      )}
      {text && (
        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">
          {linkifyText(text, { detectMentions: false })}
        </p>
      )}
      {images.length > 0 && (
        <div className={text || quotes.length ? 'mt-2' : ''}>
          <NoteImageGrid images={images} zaloId={zaloId} onOpen={index => onOpenImage(images, index)} />
        </div>
      )}
      <footer className="mt-1.5 flex h-6 items-center gap-1.5 text-11 text-muted-foreground">
        <time dateTime={created ? new Date(created).toISOString() : undefined} title={fullTime}>{time}</time>
        {edited && <span title={editedTitle}>· {tr('đã sửa')}</span>}
        <div className={`ml-auto flex items-center gap-0.5 transition-opacity ${confirmDelete ? 'opacity-100' : 'opacity-0 focus-within:opacity-100 group-hover:opacity-100'}`}>
          {copyText && (
            <IconButton title={tr('Sao chép chữ')} onClick={() => onCopy(copyText)}>
              <CopyIcon className="h-3.5 w-3.5" />
            </IconButton>
          )}
          <IconButton title={tr('Sửa')} onClick={onEdit}>
            <EditIcon className="h-3.5 w-3.5" />
          </IconButton>
          <IconButton title={confirmDelete ? tr('Bấm lần nữa để xoá') : tr('Xoá')} danger active={confirmDelete}
            onClick={() => { if (confirmDelete) { setConfirmDelete(false); onDelete(); } else setConfirmDelete(true); }}>
            <TrashIcon className="h-3.5 w-3.5" />
            {confirmDelete && tr('Xoá?')}
          </IconButton>
        </div>
      </footer>
    </article>
  );
}

const NoteCard = React.memo(NoteCardImpl);
export default NoteCard;
