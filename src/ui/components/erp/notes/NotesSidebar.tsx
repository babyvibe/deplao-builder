import React from 'react';
import { Button, DropdownMenu, DropdownMenuItem } from '@/components/ui';
import { EditIcon, FolderIcon, MoreHorizontalIcon, PlusIcon, StarIcon, ClockIcon, FileTextIcon, TrashIcon } from '@/components/common/icons';
import { tr } from '../../../../shared/i18n';
import { rem } from '@/lib/app/uiScale';
import type { ErpNoteFolder } from '../../../../models/erp';

export type NoteView = 'all' | 'starred' | 'recent';
export type NoteScope = { view: NoteView; folderId?: number };

interface Props {
  scope: NoteScope;
  counts: { all: number; starred: number; recent: number };
  folders: ErpNoteFolder[];
  folderCounts: Map<number, number>;
  onScope: (s: NoteScope) => void;
  onCreate: () => void;
  onNewFolder: () => void;
  onRenameFolder: (id: number, name: string) => void;
  onDeleteFolder: (id: number) => void;
  /** Drawer mode: fixed width panel with a shadow instead of an inline column. */
  drawer?: boolean;
}

export function buildFolderTree(folders: any[], parentId?: number, trail = new Set<number>()): any[] {
  return folders
    .filter(f => f && typeof f.id === 'number' && Number.isFinite(f.id))
    .filter(f => (f.parent_id ?? undefined) === parentId)
    .filter((f, i, arr) => arr.findIndex(x => x.id === f.id) === i)
    .map(f => {
      if (trail.has(f.id)) return { ...f, children: [] };
      const next = new Set(trail);
      next.add(f.id);
      return { ...f, children: buildFolderTree(folders, f.id, next) };
    });
}

function Row({ active, icon, label, count, onClick, extra, indent = 0 }: {
  active: boolean; icon: React.ReactNode; label: string; count: number; onClick: () => void; extra?: React.ReactNode; indent?: number;
}) {
  return (
    <div
      className={`group flex h-9 items-center gap-2 rounded-lg pr-1 text-sm transition-colors ${active ? 'bg-primary/10 text-primary' : 'text-foreground/80 hover:bg-muted'}`}
      style={{ paddingLeft: rem(8 + indent * 14) }}
    >
      <button type="button" onClick={onClick} className="flex h-full min-w-0 flex-1 items-center gap-2 text-left" title={label}>
        <span className="shrink-0">{icon}</span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
      </button>
      {extra}
      <span className={`w-6 shrink-0 text-right text-13 ${active ? 'text-primary' : 'text-subtle-foreground'}`}>{count}</span>
    </div>
  );
}

export default function NotesSidebar({ scope, counts, folders, folderCounts, onScope, onCreate, onNewFolder, onRenameFolder, onDeleteFolder, drawer }: Props) {
  const tree = React.useMemo(() => buildFolderTree(folders), [folders]);
  const renderFolder = (f: any, level: number): React.ReactNode => (
    <React.Fragment key={f.id}>
      <Row
        indent={level}
        active={scope.folderId === f.id}
        icon={<FolderIcon className="size-4" />}
        label={f.name}
        count={folderCounts.get(f.id) ?? 0}
        onClick={() => onScope({ view: 'all', folderId: f.id })}
        extra={(
          <DropdownMenu
            align="end"
            trigger={<button type="button" aria-label={tr('Tuỳ chọn thư mục')} className="flex size-6 items-center justify-center rounded text-muted-foreground opacity-0 hover:bg-accent group-hover:opacity-100 focus-visible:opacity-100"><MoreHorizontalIcon className="size-4" /></button>}
          >
            <DropdownMenuItem icon={<EditIcon className="size-4" />} onSelect={() => onRenameFolder(f.id, f.name)}>{tr('Đổi tên thư mục')}</DropdownMenuItem>
            <DropdownMenuItem destructive icon={<TrashIcon className="size-4" />} onSelect={() => onDeleteFolder(f.id)}>{tr('Xoá thư mục')}</DropdownMenuItem>
          </DropdownMenu>
        )}
      />
      {f.children?.map((c: any) => renderFolder(c, level + 1))}
    </React.Fragment>
  );

  return (
    <div className={`flex w-60 shrink-0 flex-col border-r border-border bg-card ${drawer ? 'h-full shadow-lg' : ''}`}>
      <div className="p-4">
        <Button className="w-full" leftIcon={<PlusIcon className="size-4" />} onClick={onCreate}>{tr('Note mới')}</Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        <Row active={scope.view === 'all' && scope.folderId === undefined} icon={<FileTextIcon className="size-4" />} label={tr('Tất cả ghi chú')} count={counts.all} onClick={() => onScope({ view: 'all' })} />
        <Row active={scope.view === 'starred'} icon={<StarIcon className="size-4" />} label={tr('Gắn sao')} count={counts.starred} onClick={() => onScope({ view: 'starred' })} />
        <Row active={scope.view === 'recent'} icon={<ClockIcon className="size-4" />} label={tr('Gần đây')} count={counts.recent} onClick={() => onScope({ view: 'recent' })} />

        <div className="mb-1 mt-5 flex items-center justify-between px-2">
          <p className="text-11 font-semibold uppercase tracking-wider text-subtle-foreground">{tr('Thư mục')}</p>
          <Button size="icon-sm" variant="ghost" aria-label={tr('Tạo thư mục')} onClick={onNewFolder}><PlusIcon className="size-4" /></Button>
        </div>
        {tree.map(f => renderFolder(f, 0))}
        {tree.length === 0 && <p className="px-2 py-2 text-13 text-subtle-foreground">{tr('Chưa có thư mục')}</p>}
      </div>
    </div>
  );
}
