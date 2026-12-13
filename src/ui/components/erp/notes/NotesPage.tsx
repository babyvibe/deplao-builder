import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useErpNoteStore } from '@/store/erp/erpNoteStore';
import { ConfirmDialog, PromptDialog } from '../shared/ErpDialogs';
import NoteShareModal from './NoteShareModal';
import NoteVersionHistory from './NoteVersionHistory';
import NotesSidebar, { NoteScope } from './NotesSidebar';
import NoteList from './NoteList';
import NoteEditor from './NoteEditor';
import { isRecent } from './noteUtils';
import DataAccessor from '@/lib/data/DataAccessor';
import { withErpDeniedNotice } from '@/store/erp/erpStoreHelpers';
import { FileTextIcon } from '@/components/common/icons';
import { tr } from '../../../../shared/i18n';
import {
  Button, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, DialogTitle, EmptyState, FormField, Input, Select,
} from '@/components/ui';
import type { ErpNote, ErpNoteTag } from '../../../../models/erp';

interface Props {
  initialAction?: 'create';
  onActionConsumed?: () => void;
}

export default function NotesPage({ initialAction, onActionConsumed }: Props = {}) {
  const { folders, notes, tags: storeTags, activeNoteId, loadFolders, loadNotes, loadTags, createNote, updateNote, deleteNote, setActiveNote } = useErpNoteStore();
  const [scope, setScope] = useState<NoteScope>({ view: 'all' });
  const [search, setSearch] = useState('');
  const [tagId, setTagId] = useState<number | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [revision, setRevision] = useState(0);
  const [showFolderDialog, setShowFolderDialog] = useState(false);
  const [folderForm, setFolderForm] = useState({ name: '', parent_id: '' });
  const [folderError, setFolderError] = useState('');
  const folderNameRef = useRef<HTMLInputElement>(null);
  const [folderDeleteTarget, setFolderDeleteTarget] = useState<number | null>(null);
  const [renameFolderTarget, setRenameFolderTarget] = useState<{ id: number; name: string } | null>(null);
  const [deleteNoteTarget, setDeleteNoteTarget] = useState<string | null>(null);
  const [showShare, setShowShare] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [detail, setDetail] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const [widthRem, setWidthRem] = useState(80);

  // Measure the pane in rem so the layout follows the root font scale, not raw pixels.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const measure = () => {
      const root = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setWidthRem(el.clientWidth / root);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const wide = widthRem >= 62;
  const narrow = widthRem < 44;
  const selectNote = (id: string) => { setActiveNote(id); setDetail(true); };

  // Load everything once; filtering and counting happen on the client.
  useEffect(() => {
    void loadFolders();
    void loadNotes({});
    void loadTags();
  }, []);

  const createInScope = async () => {
    const note = await createNote({ title: tr('Note mới'), content: '', folder_id: scope.folderId });
    if (note) {
      setScope(s => (s.view === 'all' ? s : { view: 'all', folderId: s.folderId }));
      selectNote(note.id);
    }
  };

  const consumed = useRef(false);
  useEffect(() => {
    if (initialAction !== 'create' || consumed.current) return;
    consumed.current = true;
    void createInScope().finally(() => onActionConsumed?.());
  }, [initialAction]);

  const activeNote = notes.find(n => n.id === activeNoteId) ?? null;

  const counts = useMemo(() => ({
    all: notes.length,
    starred: notes.filter(n => n.pinned).length,
    recent: notes.filter(n => isRecent(n)).length,
  }), [notes]);

  const folderCounts = useMemo(() => {
    const m = new Map<number, number>();
    notes.forEach(n => { if (n.folder_id != null) m.set(n.folder_id, (m.get(n.folder_id) ?? 0) + 1); });
    return m;
  }, [notes]);

  const allTags = useMemo(() => {
    const m = new Map<number, ErpNoteTag>();
    storeTags.forEach(t => m.set(t.id, t));
    notes.forEach(n => n.tags?.forEach(t => m.set(t.id, t)));
    return [...m.values()];
  }, [storeTags, notes]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return notes
      .filter(n => scope.folderId === undefined || n.folder_id === scope.folderId)
      .filter(n => scope.view !== 'starred' || n.pinned)
      .filter(n => scope.view !== 'recent' || isRecent(n))
      .filter(n => tagId === null || n.tags?.some(t => t.id === tagId))
      .filter(n => !q || n.title.toLowerCase().includes(q) || n.content.toLowerCase().includes(q))
      .sort((a, b) => b.updated_at - a.updated_at);
  }, [notes, scope, search, tagId]);

  const listTitle = scope.folderId !== undefined
    ? (folders.find(f => f.id === scope.folderId)?.name ?? tr('Tất cả ghi chú'))
    : scope.view === 'starred' ? tr('Gắn sao') : scope.view === 'recent' ? tr('Gần đây') : tr('Tất cả ghi chú');

  const toggleStar = (n: ErpNote) => { void updateNote(n.id, { pinned: n.pinned ? 0 : 1 }); };

  const openFolderDialog = () => {
    setFolderForm({ name: '', parent_id: scope.folderId !== undefined ? String(scope.folderId) : '' });
    setFolderError('');
    setShowFolderDialog(true);
  };

  const saveFolder = async () => {
    const name = folderForm.name.trim();
    if (!name) { setFolderError(tr('Nhập tên thư mục')); folderNameRef.current?.focus(); return; }
    withErpDeniedNotice(await DataAccessor.erpCreateNoteFolder({ name, parent_id: folderForm.parent_id ? Number(folderForm.parent_id) : undefined }));
    await loadFolders();
    setShowFolderDialog(false);
  };

  const sidebar = (
    <NotesSidebar
      drawer={!wide}
      scope={scope}
      counts={counts}
      folders={folders}
      folderCounts={folderCounts}
      onScope={s => { setScope(s); setTagId(null); setSidebarOpen(false); setDetail(false); }}
      onCreate={() => { setSidebarOpen(false); void createInScope(); }}
      onNewFolder={() => { setSidebarOpen(false); openFolderDialog(); }}
      onRenameFolder={(id, name) => setRenameFolderTarget({ id, name })}
      onDeleteFolder={setFolderDeleteTarget}
    />
  );

  return (
    <div ref={rootRef} className="relative flex h-full overflow-hidden">
      {!fullscreen && wide && sidebar}

      {!fullscreen && !wide && sidebarOpen && (
        <>
          <div className="absolute inset-0 z-20 bg-black/40" onClick={() => setSidebarOpen(false)} />
          <div className="absolute inset-y-0 left-0 z-30">{sidebar}</div>
        </>
      )}

      {!fullscreen && (!narrow || !detail || !activeNote) && (
        <NoteList
          title={listTitle}
          notes={visible}
          activeId={activeNoteId}
          search={search}
          onSearch={setSearch}
          tags={allTags}
          tagId={tagId}
          onTag={setTagId}
          onSelect={selectNote}
          onToggleStar={toggleStar}
          narrow={narrow}
          onOpenSidebar={wide ? undefined : () => setSidebarOpen(true)}
        />
      )}

      {activeNote && (!narrow || detail || fullscreen) ? (
        <NoteEditor
          key={`${activeNote.id}:${revision}`}
          note={activeNote}
          folders={folders}
          fullscreen={fullscreen}
          onFullscreen={setFullscreen}
          onSave={patch => updateNote(activeNote.id, patch)}
          onToggleStar={() => toggleStar(activeNote)}
          onMoveFolder={folderId => { void updateNote(activeNote.id, { folder_id: folderId }); }}
          onShare={() => setShowShare(true)}
          onHistory={() => setShowHistory(true)}
          onDelete={() => setDeleteNoteTarget(activeNote.id)}
          onBack={narrow ? () => setDetail(false) : undefined}
        />
      ) : !narrow ? (
        <div className="flex flex-1 items-center justify-center bg-background">
          <EmptyState
            icon={<FileTextIcon className="size-6" />}
            title={tr('Chọn một note để xem / chỉnh sửa')}
            description={tr('hoặc tạo note mới từ danh sách bên trái')}
            action={<Button variant="outline" onClick={createInScope}>{tr('Note mới')}</Button>}
          />
        </div>
      ) : null}

      <Dialog open={showFolderDialog} onOpenChange={open => { if (!open) setShowFolderDialog(false); }} size="sm" dirty={!!folderForm.name.trim()}>
        <DialogHeader>
          <DialogTitle>{tr('Tạo thư mục')}</DialogTitle>
          <DialogClose />
        </DialogHeader>
        <DialogBody className="space-y-5">
          <FormField label={tr('Tên thư mục')} htmlFor="erp-note-folder-name" error={folderError}>
            <Input
              ref={folderNameRef}
              id="erp-note-folder-name"
              invalid={!!folderError}
              value={folderForm.name}
              onChange={e => { setFolderForm(v => ({ ...v, name: e.target.value })); if (folderError) setFolderError(''); }}
              onBlur={() => { if (!folderForm.name.trim()) setFolderError(tr('Nhập tên thư mục')); }}
              placeholder={tr('Nhập tên thư mục...')}
            />
          </FormField>
          <FormField label={tr('Thư mục cha')} htmlFor="erp-note-folder-parent">
            <Select id="erp-note-folder-parent" value={folderForm.parent_id} onChange={e => setFolderForm(v => ({ ...v, parent_id: e.target.value }))}>
              <option value="">{tr('Thư mục gốc')}</option>
              {folders.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
            </Select>
          </FormField>
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={() => setShowFolderDialog(false)}>{tr('Huỷ')}</Button>
          <Button onClick={saveFolder}>{tr('Tạo')}</Button>
        </DialogFooter>
      </Dialog>

      {renameFolderTarget && (
        <PromptDialog
          title={tr('Đổi tên thư mục')}
          defaultValue={renameFolderTarget.name}
          placeholder={tr('Tên thư mục mới...')}
          onConfirm={async name => {
            withErpDeniedNotice(await DataAccessor.erpRenameNoteFolder(renameFolderTarget.id, name));
            await loadFolders();
            setRenameFolderTarget(null);
          }}
          onCancel={() => setRenameFolderTarget(null)}
        />
      )}
      {folderDeleteTarget !== null && (
        <ConfirmDialog
          message={tr('Xoá thư mục này? Các note sẽ được chuyển về thư mục gốc.')}
          confirmLabel={tr('Xoá')}
          onConfirm={async () => {
            withErpDeniedNotice(await DataAccessor.erpDeleteNoteFolder(Number(folderDeleteTarget)));
            if (scope.folderId === folderDeleteTarget) setScope({ view: 'all' });
            await loadFolders();
            await loadNotes({});
            setFolderDeleteTarget(null);
          }}
          onCancel={() => setFolderDeleteTarget(null)}
        />
      )}
      {deleteNoteTarget && (
        <ConfirmDialog
          message={tr('Xoá note này? Hành động không thể hoàn tác.')}
          confirmLabel={tr('Xoá')}
          onConfirm={async () => { await deleteNote(deleteNoteTarget); setDeleteNoteTarget(null); }}
          onCancel={() => setDeleteNoteTarget(null)}
        />
      )}
      {showShare && activeNote && <NoteShareModal note={activeNote} onClose={() => setShowShare(false)} />}
      {showHistory && activeNote && (
        <NoteVersionHistory
          note={activeNote}
          onClose={() => setShowHistory(false)}
          onRestored={() => { void loadNotes({}); setRevision(r => r + 1); }}
        />
      )}
    </div>
  );
}
