/**
 * Notes of the open conversation (crm_notes): a panel that slides in from the right of the chat.
 *
 * - Over the right side of the chat like the other right panels, so the chat keeps its width. The chat stays usable
 *   (copy a message, right-click "Thêm vào ghi chú hội thoại", drag a picture over): clicking it does not close the panel;
 *   ✕, Esc or the note button do.
 * - Newest first: the latest note at the top, one label per day, search by words.
 * - "Thêm vào ghi chú hội thoại" and the multi-select bar open the new-note dialog at once (store/chat/notesPanelStore
 *   composerRequest), also when the panel was closed.
 * - A note has text, images (Ctrl+V, the image button, a drop, photos of a message) and quoted messages that jump back to the chat.
 * - The draft of each conversation stays in memory (store/chat/notesPanelStore) until it is saved.
 */
import React from 'react';
import { createPortal } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';
import { CloseIcon, CloudIcon, FileTextIcon, SearchIcon } from '@/components/common/icons';
import { Spinner } from '@/components/common/PageLoading';
import MediaViewer, { type MediaViewerImage } from '@/components/chat/media/MediaViewer';
import DataAccessor from '@/lib/data/DataAccessor';
import { isZalo } from '@/lib/channels/channelHelper';
import { persistNoteDraft } from '@/lib/chat/notes/noteActions';
import { imageFilesFromClipboard, noteDropImages, readNoteDrop } from '@/lib/chat/notes/noteImageInput';
import { noteImageUrl } from '@/lib/chat/notes/noteImageUrl';
import { filterNotes, groupNotesByDay } from '@/lib/chat/notes/noteTimeline';
import { useConversationNotes } from '@/hooks/chat/useConversationNotes';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useAppStore } from '@/store/app/appStore';
import { useChatStore } from '@/store/chat/chatStore';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { EMPTY_NOTE_DRAFT, noteDraftKey, useNotesPanelStore, type NoteDraft } from '@/store/chat/notesPanelStore';
import type { CRMNote } from '@/store/crm/crmStore';
import { parseNoteAttachments, type NoteImageAttachment } from '../../../../shared/crm/noteAttachments';
import { NoteViewModal } from '../groups/NoteViewModal';
import NoteCard from './NoteCard';
import NoteEditor, { addImagesToDraft } from './NoteEditor';
import { tr, trc } from '../../../../shared/i18n';
import { Input, Button, Dialog, DialogHeader, DialogTitle, DialogBody } from '@/components/ui';

const FRESH_MS = 2500;

/** React events from the viewer / dialog (portals) still bubble to the panel: only those from the panel itself count. */
function fromPanel(e: React.SyntheticEvent): boolean {
  return e.currentTarget.contains(e.target as Node);
}

function HeaderButton({ title, onClick, active = false, children }: { title: string; onClick: () => void; active?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} title={title} aria-label={title}
      className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
        active ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground'
      } press-sm`}>
      {children}
    </button>
  );
}

export default function ConversationNotesPanel({ accountId, threadId, onClose }: {
  accountId: string;
  threadId: string;
  onClose: () => void;
}) {
  const showNotification = useAppStore(s => s.showNotification);
  const contact = useChatStore(useShallow((s) => {
    const c = s.contacts[accountId]?.find(item => item.contact_id === threadId);
    return { contact_type: c?.contact_type, alias: c?.alias, display_name: c?.display_name };
  }));
  const threadType = useChatStore(s => (s.activeThreadId === threadId ? s.activeThreadType : null));
  const accountChannel = useAccountStore(s => s.accounts.find(account => account.zalo_id === accountId)?.channel);
  const isEmployee = useEmployeeStore(s => s.mode === 'employee');
  const isGroup = threadType === 1 || contact.contact_type === 'group';
  const title = contact.alias || contact.display_name || '';

  const { notes, loaded, reload, applySaved, applyDeleted } = useConversationNotes(accountId, threadId);
  const draftKey = noteDraftKey(accountId, threadId);
  const draft = useNotesPanelStore(s => s.drafts[draftKey] || EMPTY_NOTE_DRAFT);
  const pendingImages = useNotesPanelStore(s => s.pendingImages[draftKey] || 0);
  const focusTick = useNotesPanelStore(s => s.focusTick);
  const composerRequest = useNotesPanelStore(s => s.composerRequest);
  const updateDraft = React.useCallback(
    (update: (current: NoteDraft) => NoteDraft) => useNotesPanelStore.getState().updateDraft(draftKey, update),
    [draftKey],
  );

  const [query, setQuery] = React.useState('');
  const [searchOpen, setSearchOpen] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [editing, setEditing] = React.useState<{ id: number; draft: NoteDraft } | null>(null);
  const [editSaving, setEditSaving] = React.useState(false);
  const [freshId, setFreshId] = React.useState<number | null>(null);
  const [viewer, setViewer] = React.useState<{ images: MediaViewerImage[]; index: number } | null>(null);
  const [zaloNoteOpen, setZaloNoteOpen] = React.useState(false);
  const [dragging, setDragging] = React.useState(false);
  const [composerOpen, setComposerOpen] = React.useState(false);
  const draftHasContent = draft.text.trim() !== '' || draft.images.length > 0;
  const dragDepth = React.useRef(0);
  const listRef = React.useRef<HTMLDivElement>(null);
  const searchRef = React.useRef<HTMLInputElement>(null);

  // Another conversation: its own notes, nothing left open from the previous one. Not on mounting: a dialog asked for before the
  // panel opened must stay open (StrictMode runs the effects twice).
  const shownKey = React.useRef(draftKey);
  React.useEffect(() => {
    if (shownKey.current === draftKey) return;
    shownKey.current = draftKey;
    setComposerOpen(false);
    setQuery('');
    setSearchOpen(false);
    setEditing(null);
    setViewer(null);
    setFreshId(null);
  }, [draftKey]);

  // Messages added to the notes (menu, multi-select bar): the new-note dialog opens at once, also when the panel opens with it
  React.useEffect(() => {
    if (composerRequest?.key !== draftKey) return;
    if (useNotesPanelStore.getState().takeComposerRequest(draftKey)) setComposerOpen(true);
  }, [composerRequest, draftKey]);

  React.useEffect(() => {
    if (freshId === null) return;
    const timer = window.setTimeout(() => setFreshId(null), FRESH_MS);
    return () => window.clearTimeout(timer);
  }, [freshId]);

  const visible = React.useMemo(() => filterNotes(notes, query), [notes, query]);
  const groups = React.useMemo(() => groupNotesByDay(visible), [visible]);

  // Newest note at the top: back to it on opening, when the search changes, when a note is added (not after an edit or a delete)
  const scrollStateRef = React.useRef({ key: '', count: 0 });
  React.useLayoutEffect(() => {
    const el = listRef.current;
    if (!el || !loaded) return;
    const key = `${accountId}\u0000${threadId}\u0000${query}`;
    const previous = scrollStateRef.current;
    if (previous.key !== key || visible.length > previous.count) el.scrollTop = 0;
    scrollStateRef.current = { key, count: visible.length };
  }, [visible.length, loaded, accountId, threadId, query]);

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const res = await persistNoteDraft({ accountId, threadId, isGroup, draft });
      if (!res.success) {
        showNotification(res.error || tr('Không lưu được ghi chú'), 'error');
        return;
      }
      useNotesPanelStore.getState().clearDraft(draftKey);
      setComposerOpen(false);
      if (res.note) {
        applySaved(res.note);
        setFreshId(Number(res.note.id));
      } else {
        reload();
      }
      setQuery('');
    } finally {
      setSaving(false);
    }
  };

  const startEdit = (note: CRMNote) => {
    setEditing({ id: Number(note.id), draft: { text: note.content || '', kept: parseNoteAttachments(note.attachments), images: [] } });
  };

  const cancelEdit = () => {
    setEditing((current) => {
      if (current) for (const image of current.draft.images) URL.revokeObjectURL(image.url);
      return null;
    });
  };

  const updateEditDraft = React.useCallback((update: (current: NoteDraft) => NoteDraft) => {
    setEditing((current) => {
      if (!current) return current;
      const next = update(current.draft);
      const still = new Set(next.images.map(image => image.key));
      for (const image of current.draft.images) if (!still.has(image.key)) URL.revokeObjectURL(image.url);
      return { ...current, draft: next };
    });
  }, []);

  const saveEdit = async (note: CRMNote) => {
    if (!editing || editSaving) return;
    setEditSaving(true);
    try {
      const res = await persistNoteDraft({ accountId, threadId, isGroup, draft: editing.draft, note });
      if (!res.success) {
        showNotification(res.error || tr('Không cập nhật được ghi chú'), 'error');
        return;
      }
      for (const image of editing.draft.images) URL.revokeObjectURL(image.url);
      setEditing(null);
      if (res.note) applySaved(res.note);
      else reload();
    } finally {
      setEditSaving(false);
    }
  };

  const deleteNote = async (note: CRMNote) => {
    const res: any = await DataAccessor.deleteCRMNote({ zaloId: accountId, noteId: Number(note.id) });
    if (res?.success === false) {
      showNotification(tr('Không xóa được ghi chú: {{v1}}', { v1: res.error || '' }), 'error');
      return;
    }
    applyDeleted(Number(note.id));
    showNotification(tr('Đã xóa ghi chú'), 'success');
  };

  const copyText = React.useCallback((text: string) => {
    navigator.clipboard.writeText(text).then(
      () => showNotification(tr('Đã sao chép'), 'success'),
      () => showNotification(tr('Không sao chép được'), 'error'),
    );
  }, [showNotification]);

  const openImages = React.useCallback((images: NoteImageAttachment[], index: number) => {
    setViewer({
      index,
      images: images.map((image) => {
        const src = noteImageUrl(image.path, accountId);
        const fileName = image.path.split('/').pop() || '';
        return {
          src,
          displaySrc: src,
          alt: image.name || tr('Ảnh ghi chú'),
          defaultName: image.name || fileName,
          ...(isEmployee ? {} : { localPath: image.path }),
        };
      }),
    });
  }, [accountId, isEmployee]);

  const jumpToMessage = React.useCallback((messageId: string) => {
    window.dispatchEvent(new CustomEvent('chat:jumpToMessage', { detail: { accountId, threadId, messageId } }));
  }, [accountId, threadId]);

  // ── Images dropped or pasted outside the editors go to the composer ──
  const addToComposer = (incoming: ReadonlyArray<{ blob: Blob; name?: string }>) => {
    const current = useNotesPanelStore.getState().drafts[draftKey] || EMPTY_NOTE_DRAFT;
    return addImagesToDraft(incoming, current, updateDraft);
  };

  // Files, or a picture dragged from a page / the chat (it carries a link); a text selection being moved is left alone
  const carriesImage = (e: React.DragEvent) => fromPanel(e)
    && Array.from(e.dataTransfer?.types || []).some(type => type === 'Files' || type === 'text/uri-list');
  const handleDragEnter = (e: React.DragEvent) => {
    if (!carriesImage(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepth.current += 1;
    setDragging(true);
  };
  const handleDragOver = (e: React.DragEvent) => {
    if (!carriesImage(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  };
  const handleDragLeave = (e: React.DragEvent) => {
    if (!carriesImage(e)) return;
    e.stopPropagation();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (!dragDepth.current) setDragging(false);
  };
  const handleDrop = (e: React.DragEvent) => {
    if (!carriesImage(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepth.current = 0;
    setDragging(false);
    const payload = readNoteDrop(e.dataTransfer);
    if (!payload.files.length && !payload.imageUrls.length && !payload.localPaths.length) {
      showNotification(tr('Chỉ thả được ảnh vào ghi chú'), 'info');
      return;
    }
    void noteDropImages(payload).then((images) => {
      if (!images.length) showNotification(tr('Không đọc được ảnh vừa thả'), 'error');
      else void addToComposer(images);
    });
  };

  // A paste with the focus elsewhere in the panel (a note, the search box): the editors stop the images they take themselves.
  // Stopped here too, or the chat composer (it listens on the window) would take the picture.
  const handlePanelPaste = (e: React.ClipboardEvent) => {
    if (!fromPanel(e)) return;
    const files = imageFilesFromClipboard(e.clipboardData);
    if (!files.length) return;
    e.stopPropagation();
    if (!e.clipboardData.getData('text/plain')) e.preventDefault();
    void addToComposer(files.map(file => ({ blob: file })));
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // The image viewer and the Zalo note dialog close themselves on Esc
    if (e.key !== 'Escape' || e.defaultPrevented || viewer || zaloNoteOpen || !fromPanel(e)) return;
    e.stopPropagation();
    if (searchOpen && document.activeElement === searchRef.current) {
      setSearchOpen(false);
      setQuery('');
      return;
    }
    onClose();
  };

  const toggleSearch = () => {
    setSearchOpen((open) => {
      if (open) setQuery('');
      return !open;
    });
  };
  React.useEffect(() => {
    if (searchOpen) searchRef.current?.focus();
  }, [searchOpen]);

  const editingNote = editing ? notes.find(note => Number(note.id) === editing.id) : null;
  // Same place as the other right panels (App.tsx): over the chat, which keeps its full width underneath.
  const shell = 'absolute inset-y-0 right-0 z-40 w-[21.25rem] max-w-[92vw] border-l border-border';

  return (
    <aside
      className={`notes-panel-in flex flex-col overflow-hidden bg-card outline-none ${shell}`}
      tabIndex={-1}
      data-composer-focus-keep
      aria-label={tr('Ghi chú hội thoại')}
      onKeyDown={handleKeyDown}
      onPaste={handlePanelPaste}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <header className="flex shrink-0 items-center gap-1 border-b border-border py-2 pl-4 pr-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-foreground">{trc('tên mục', 'Ghi chú')}</h2>
            {notes.length > 0 && (
              <span className="rounded-full bg-muted px-1.5 text-11 font-semibold tabular-nums leading-5 text-muted-foreground">{notes.length}</span>
            )}
          </div>
          {title && <p className="truncate text-xs text-muted-foreground">{title}</p>}
        </div>
        {notes.length > 0 && (
          <HeaderButton title={tr('Tìm trong ghi chú')} onClick={toggleSearch} active={searchOpen}>
            <SearchIcon className="h-4 w-4" />
          </HeaderButton>
        )}
        {isGroup && isZalo(accountChannel) && (
          <HeaderButton title={tr('Tạo ghi chú nhóm Zalo (cả nhóm cùng thấy)')} onClick={() => setZaloNoteOpen(true)}>
            <CloudIcon className="h-4 w-4" />
          </HeaderButton>
        )}
        <HeaderButton title={tr('Đóng (Esc)')} onClick={onClose}>
          <CloseIcon className="h-4 w-4" />
        </HeaderButton>
      </header>

      {searchOpen && (
        <div className="shrink-0 border-b border-border px-3 py-2">
          <Input controlSize="sm" ref={searchRef} value={query} onChange={e => setQuery(e.target.value)} placeholder={tr('Tìm theo chữ trong ghi chú…')}
            className="w-full" />
        </div>
      )}

      <div ref={listRef} className="relative min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {!loaded ? (
          <div className="flex justify-center py-10"><Spinner size={5} /></div>
        ) : notes.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center px-5 py-10 text-center">
            <FileTextIcon className="h-8 w-8 text-muted-foreground/60" />
            <p className="mt-3 text-sm font-semibold text-foreground">{tr('Chưa có ghi chú')}</p>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              {tr('Ghi lại điều cần nhớ về hội thoại này. Dán ảnh bằng Ctrl+V, hoặc chuột phải vào tin nhắn để thêm vào đây.')}
            </p>
          </div>
        ) : groups.length === 0 ? (
          <p className="py-10 text-center text-xs text-muted-foreground">{tr('Không có ghi chú nào khớp')}</p>
        ) : groups.map(group => (
          <section key={group.key}>
            <div className="sticky top-0 z-[1] flex justify-center bg-card/90 py-2 backdrop-blur-sm">
              <span className="rounded-full bg-muted px-2.5 py-0.5 text-11 font-medium text-muted-foreground">{group.label}</span>
            </div>
            <div className="flex flex-col gap-2">
              {group.notes.map(note => (editing && editing.id === Number(note.id) && editingNote ? (
                <div key={note.id} className="rounded-xl border border-primary/50 bg-background p-2">
                  <NoteEditor
                    variant="inline"
                    draft={editing.draft}
                    onChange={updateEditDraft}
                    onSubmit={() => void saveEdit(editingNote)}
                    onCancel={cancelEdit}
                    saving={editSaving}
                    placeholder={tr('Nội dung ghi chú')}
                    submitLabel={tr('Lưu')}
                    zaloId={accountId}
                    autoFocus
                  />
                </div>
              ) : (
                <NoteCard
                  key={note.id}
                  note={note}
                  zaloId={accountId}
                  fresh={freshId === Number(note.id)}
                  onEdit={() => startEdit(note)}
                  onDelete={() => void deleteNote(note)}
                  onCopy={copyText}
                  onOpenImage={openImages}
                  onJumpToMessage={jumpToMessage}
                />
              )))}
            </div>
          </section>
        ))}
      </div>

      <div className="shrink-0 border-t border-border p-3">
        <Button variant="secondary" className="w-full" onClick={() => setComposerOpen(true)}>
          {draftHasContent ? tr('Tiếp tục ghi chú…') : tr('Viết ghi chú…')}
        </Button>
      </div>

      <Dialog open={composerOpen} onOpenChange={next => { if (!next && !saving) setComposerOpen(false); }} size="md"
        dirty={draftHasContent}>
        <DialogHeader>
          <DialogTitle>{tr('Ghi chú mới')}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <NoteEditor
            variant="composer"
            draft={draft}
            onChange={updateDraft}
            onSubmit={() => void handleSave()}
            saving={saving}
            pendingImages={pendingImages}
            placeholder={tr('Viết ghi chú… (dán ảnh bằng Ctrl+V)')}
            submitLabel={tr('Lưu')}
            zaloId={accountId}
            autoFocus
            focusTick={focusTick}
          />
        </DialogBody>
      </Dialog>

      {dragging && (
        <div className="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-xl border-2 border-dashed border-primary bg-primary/10">
          <span className="rounded-lg bg-card px-3 py-1.5 text-sm font-medium text-primary shadow-sm">{tr('Thả ảnh để thêm vào ghi chú')}</span>
        </div>
      )}

      {viewer && createPortal(
        <MediaViewer images={viewer.images} initialIndex={viewer.index} zaloId={accountId} onClose={() => setViewer(null)} />,
        document.body,
      )}

      {zaloNoteOpen && createPortal(
        <NoteViewModal groupId={threadId} initialTitle="" activeAccountId={accountId} onClose={() => setZaloNoteOpen(false)} />,
        document.body,
      )}
    </aside>
  );
}
