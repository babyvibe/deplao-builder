import React from 'react';
import { Button, EmptyState, Input } from '@/components/ui';
import { Popover } from '@/components/ui/popover';
import { FilterIcon, FolderIcon, SearchIcon, StarIcon, FileTextIcon, CheckIcon } from '@/components/common/icons';
import { tr } from '../../../../shared/i18n';
import type { ErpNote, ErpNoteTag } from '../../../../models/erp';
import { formatNoteTime, stripMarkdown } from './noteUtils';

interface Props {
  title: string;
  notes: ErpNote[];
  activeId: string | null;
  search: string;
  onSearch: (v: string) => void;
  tags: ErpNoteTag[];
  tagId: number | null;
  onTag: (id: number | null) => void;
  onSelect: (id: string) => void;
  onToggleStar: (note: ErpNote) => void;
  /** Narrow window: the list fills the width. */
  narrow?: boolean;
  /** Shown when the folder pane is collapsed. */
  onOpenSidebar?: () => void;
}

export default function NoteList({ title, notes, activeId, search, onSearch, tags, tagId, onTag, onSelect, onToggleStar, narrow, onOpenSidebar }: Props) {
  const filterRef = React.useRef<HTMLButtonElement>(null);
  const [open, setOpen] = React.useState(false);

  return (
    <div className={`flex min-w-0 flex-col border-r border-border bg-background ${narrow ? 'w-full' : 'w-[23rem] shrink-0'}`}>
      <div className="flex items-center gap-2 px-4 pt-4">
        {onOpenSidebar && (
          <Button variant="outline" size="icon" aria-label={tr('Thư mục')} onClick={onOpenSidebar}><FolderIcon className="size-4" /></Button>
        )}
        <Input
          className="min-w-0"
          wrapperClassName="min-w-0 flex-1"
          leftIcon={<SearchIcon className="size-4" />}
          placeholder={tr('Tìm ghi chú…')}
          value={search}
          onChange={e => onSearch(e.target.value)}
        />
        <Button
          ref={filterRef}
          variant={tagId !== null ? 'secondary' : 'outline'}
          size="icon"
          aria-label={tr('Lọc theo thẻ')}
          onClick={() => setOpen(v => !v)}
        ><FilterIcon className="size-4" /></Button>
        <Popover open={open} onOpenChange={setOpen} anchorRef={filterRef} placement="bottom-end" className="w-56">
          <p className="px-2 py-1.5 text-13 font-medium text-muted-foreground">{tr('Lọc theo thẻ')}</p>
          {tags.length === 0 && <p className="px-2 py-2 text-13 text-subtle-foreground">{tr('Chưa có thẻ nào')}</p>}
          {[{ id: null as number | null, name: tr('Tất cả thẻ') }, ...tags].map(t => (
            <button
              key={t.id ?? 'all'}
              type="button"
              onClick={() => { onTag(t.id); setOpen(false); }}
              className="flex h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-sm hover:bg-muted"
            >
              <span className="min-w-0 flex-1 truncate">{t.name}</span>
              {tagId === t.id && <CheckIcon className="size-4 text-primary" />}
            </button>
          ))}
        </Popover>
      </div>
      <p className="px-4 pb-2 pt-4 text-sm font-semibold text-foreground">{title} ({notes.length})</p>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-4 pb-4">
        {notes.map(note => {
          const selected = note.id === activeId;
          const starred = !!note.pinned;
          const excerpt = stripMarkdown(note.content);
          return (
            <div
              key={note.id}
              role="button"
              tabIndex={0}
              onClick={() => onSelect(note.id)}
              onKeyDown={e => { if (e.key === 'Enter') onSelect(note.id); }}
              className={`cursor-pointer rounded-xl border p-4 transition-colors ${selected ? 'border-primary bg-primary/5' : 'border-border bg-card hover:bg-muted'}`}
            >
              <div className="flex items-start gap-2">
                <p className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">{note.title || tr('Note mới')}</p>
                <button
                  type="button"
                  aria-label={starred ? tr('Bỏ gắn sao') : tr('Gắn sao')}
                  onClick={e => { e.stopPropagation(); onToggleStar(note); }}
                  className={`press-sm -m-1 flex size-7 shrink-0 items-center justify-center rounded-md hover:bg-accent ${starred ? 'text-warning' : 'text-subtle-foreground'}`}
                ><StarIcon className={`size-4 ${starred ? 'fill-current' : ''}`} /></button>
              </div>
              {excerpt && <p className="mt-1 line-clamp-2 text-13 text-muted-foreground">{excerpt}</p>}
              {!!note.tags?.length && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {note.tags.slice(0, 3).map(t => (
                    <span key={t.id} className="max-w-full truncate whitespace-nowrap rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">{t.name}</span>
                  ))}
                </div>
              )}
              <p className="mt-2 text-xs text-subtle-foreground">{tr('Cập nhật: {{time}}', { time: formatNoteTime(note.updated_at) })}</p>
            </div>
          );
        })}
        {notes.length === 0 && (
          <EmptyState compact icon={<FileTextIcon className="size-6" />} title={tr('Chưa có note nào')} />
        )}
      </div>
    </div>
  );
}
