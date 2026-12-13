import React, { useState } from 'react';
import type { CRMNote } from '@/store/crm/crmStore';
import { NoteImageGrid, NoteQuoteBlock } from '@/components/chat/notes/NoteAttachmentsView';
import { noteImages, noteQuotes, parseNoteAttachments } from '../../../../shared/crm/noteAttachments';
import { tr, appLocale } from '../../../../shared/i18n';
import {
  Button, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, DialogTitle, Textarea,
} from '@/components/ui';

interface NoteListProps {
  notes: CRMNote[];
  /** Returns `false` when saving fails → keeps the text being typed so the user can retry. */
  onSave: (content: string, id?: number) => Promise<void | boolean>;
  onDelete: (id: number) => Promise<void>;
}

/** Quoted messages of a note (added from the chat's notes panel). */
function NoteAttachmentsPreview({ note }: { note: CRMNote }) {
  const quotes = noteQuotes(parseNoteAttachments(note.attachments));
  if (!quotes.length) return null;
  return (
    <div className="mb-1.5 space-y-1">
      {quotes.map((quote, index) => <NoteQuoteBlock key={`${quote.msgId || 'q'}-${index}`} quote={quote} compact />)}
    </div>
  );
}

function NoteImagesPreview({ note }: { note: CRMNote }) {
  const images = noteImages(parseNoteAttachments(note.attachments));
  if (!images.length) return null;
  return <div className="mt-1.5"><NoteImageGrid images={images} zaloId={note.owner_zalo_id} /></div>;
}

export default function NoteList({ notes, onSave, onDelete }: NoteListProps) {
  const [newText, setNewText] = useState('');
  const [editId, setEditId] = useState<number | null>(null);
  const [editText, setEditText] = useState('');
  const [saving, setSaving] = useState(false);
  const [addOpen, setAddOpen] = useState(false);

  const handleAdd = async () => {
    if (!newText.trim()) return;
    setSaving(true);
    const saved = await onSave(newText.trim());
    if (saved !== false) {
      setNewText('');
      setAddOpen(false);
    }
    setSaving(false);
  };

  const handleEdit = async (note: CRMNote) => {
    if (!editText.trim()) return;
    setSaving(true);
    const saved = await onSave(editText.trim(), note.id);
    if (saved !== false) setEditId(null);
    setSaving(false);
  };

  const fmt = (ts: number) => ts ? new Date(ts).toLocaleDateString(appLocale(), { day:'2-digit', month:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit' }) : '';

  return (
    <div className="space-y-2">
      {/* Add note: the form opens in a dialog, not inline in the card */}
      <Button variant="outline" size="sm" className="w-full" onClick={() => setAddOpen(true)}>
        {tr('Thêm ghi chú…')}
      </Button>
      <Dialog open={addOpen} onOpenChange={open => { if (!open && !saving) setAddOpen(false); }}
        size="sm" dirty={newText.trim() !== ''} closeOnOverlay={!saving} closeOnEscape={!saving}>
        <DialogHeader>
          <DialogTitle>{tr('Thêm ghi chú')}</DialogTitle>
          <DialogClose />
        </DialogHeader>
        <DialogBody>
          <Textarea value={newText} onChange={e => setNewText(e.target.value)}
            placeholder={tr('Thêm ghi chú...')}
            rows={4} autoFocus
            className="w-full resize-none" />
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={() => setAddOpen(false)} disabled={saving}>{tr('Hủy')}</Button>
          <Button onClick={handleAdd} loading={saving} disabled={!newText.trim()}>{tr('Lưu')}</Button>
        </DialogFooter>
      </Dialog>

      {/* List */}
      {notes.map(note => (
        <div key={note.id} className="bg-muted/50 border border-input rounded-lg p-2.5 group">
          {editId === note.id ? (
            <div className="space-y-1.5">
              <Textarea value={editText} onChange={e => setEditText(e.target.value)}
                rows={3} autoFocus
                className="w-full resize-none" />
              <div className="flex gap-1.5">
                <button onClick={() => setEditId(null)} className="press flex-1 py-1 rounded bg-accent text-xs text-foreground/80 hover:bg-accent">{tr('Hủy')}</button>
                <button onClick={() => handleEdit(note)} disabled={saving} className="press flex-1 py-1 rounded bg-blue-600 text-xs text-white hover:bg-blue-700 disabled:opacity-50">{tr('Lưu')}</button>
              </div>
            </div>
          ) : (
            <>
              <NoteAttachmentsPreview note={note} />
              {note.content && <p className="text-xs text-foreground whitespace-pre-wrap">{note.content}</p>}
              <NoteImagesPreview note={note} />
              <div className="flex items-center justify-between mt-1.5">
                <span className="text-11 text-muted-foreground">{fmt(note.updated_at)}</span>
                <div className="opacity-0 group-hover:opacity-100 flex gap-2 transition-opacity">
                  <button onClick={() => { setEditId(note.id); setEditText(note.content); }}
                    className="text-11 text-blue-400 hover:text-blue-300">{tr('Sửa')}</button>
                  <button onClick={() => onDelete(note.id)}
                    className="text-11 text-red-400 hover:text-red-300">{tr('Xóa')}</button>
                </div>
              </div>
            </>
          )}
        </div>
      ))}

      {notes.length === 0 && <p className="text-xs text-muted-foreground text-center py-2">{tr('Chưa có ghi chú nào')}</p>}
    </div>
  );
}

