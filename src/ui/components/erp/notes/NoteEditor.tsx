import React from 'react';
import { Button, DropdownMenu, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, Input } from '@/components/ui';
import {
  CalendarIcon, CheckIcon, ChevronDownIcon, EditIcon, EyeIcon, FileTextIcon, FolderIcon, LinkIcon,
  MaximizeIcon, MinimizeIcon, MoreHorizontalIcon, ShareIcon, StarIcon, TrashIcon, UndoIcon, ClockIcon,
} from '@/components/common/icons';
import { tr } from '../../../../shared/i18n';
import type { ErpNote, ErpNoteFolder } from '../../../../models/erp';
import { formatNoteHm, formatNoteTime, NotePreview } from './noteUtils';

interface Props {
  note: ErpNote;
  folders: ErpNoteFolder[];
  fullscreen: boolean;
  onFullscreen: (v: boolean) => void;
  onSave: (patch: { title?: string; content?: string }) => Promise<ErpNote | null>;
  onToggleStar: () => void;
  onMoveFolder: (folderId: number | null) => void;
  onShare: () => void;
  onHistory: () => void;
  onDelete: () => void;
  /** Single column mode: back to the list. */
  onBack?: () => void;
}

const SAVE_DELAY = 1000;

export default function NoteEditor({ note, folders, fullscreen, onFullscreen, onSave, onToggleStar, onMoveFolder, onShare, onHistory, onDelete, onBack }: Props) {
  const [title, setTitle] = React.useState(note.title);
  const [content, setContent] = React.useState(note.content);
  const [preview, setPreview] = React.useState(false);
  const [titleError, setTitleError] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [savedAt, setSavedAt] = React.useState<number>(note.updated_at);
  const [dirty, setDirty] = React.useState(false);

  const areaRef = React.useRef<HTMLTextAreaElement>(null);
  const titleRef = React.useRef<HTMLInputElement>(null);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = React.useRef<{ title?: string; content?: string }>({});
  // Last values known to be stored: the target of "Huỷ".
  const stored = React.useRef({ title: note.title, content: note.content });
  const onSaveRef = React.useRef(onSave);
  onSaveRef.current = onSave;

  const flush = React.useCallback(async () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const patch = { ...pending.current };
    pending.current = {};
    if (patch.title !== undefined && !patch.title.trim()) delete patch.title;
    if (!Object.keys(patch).length) { setDirty(false); return; }
    setSaving(true);
    const res = await onSaveRef.current(patch);
    setSaving(false);
    if (res) {
      stored.current = { ...stored.current, ...patch };
      setSavedAt(res.updated_at || Date.now());
      if (!Object.keys(pending.current).length) setDirty(false);
    }
  }, []);

  // Switching notes remounts this component (key on the note id): write what is pending first.
  React.useEffect(() => () => { void flush(); }, [flush]);

  // Escape leaves the full screen mode.
  React.useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onFullscreen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullscreen, onFullscreen]);

  const schedule = (patch: { title?: string; content?: string }) => {
    pending.current = { ...pending.current, ...patch };
    setDirty(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { void flush(); }, SAVE_DELAY);
  };

  const changeContent = (v: string) => { setContent(v); schedule({ content: v }); };

  const cancel = () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    pending.current = {};
    setTitle(stored.current.title);
    setContent(stored.current.content);
    setTitleError(false);
    setDirty(false);
  };

  const update = async () => {
    if (!title.trim()) { setTitleError(true); titleRef.current?.focus(); return; }
    setTitleError(false);
    schedule({ title, content });
    await flush();
  };

  // Markdown helpers: edits go through execCommand so the native undo / redo stack keeps working.
  const replaceRange = (start: number, end: number, text: string, selStart: number, selEnd: number) => {
    const el = areaRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(start, end);
    if (!document.execCommand('insertText', false, text)) {
      changeContent(el.value.slice(0, start) + text + el.value.slice(end));
    }
    el.setSelectionRange(selStart, selEnd);
  };

  const wrap = (before: string, after: string, placeholder: string) => {
    const el = areaRef.current;
    if (!el) return;
    const { selectionStart: s, selectionEnd: e, value } = el;
    const sel = value.slice(s, e) || placeholder;
    replaceRange(s, e, before + sel + after, s + before.length, s + before.length + sel.length);
  };

  const linePrefix = (prefix: string | ((i: number) => string)) => {
    const el = areaRef.current;
    if (!el) return;
    const { value } = el;
    const start = value.lastIndexOf('\n', el.selectionStart - 1) + 1;
    let end = value.indexOf('\n', el.selectionEnd);
    if (end < 0) end = value.length;
    const lines = value.slice(start, end).split('\n');
    const next = lines.map((l, i) => {
      const bare = l.replace(/^\s{0,3}(#{1,6}\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)/, '');
      return (typeof prefix === 'function' ? prefix(i) : prefix) + bare;
    }).join('\n');
    replaceRange(start, end, next, start, start + next.length);
  };

  const insertLink = () => {
    const el = areaRef.current;
    if (!el) return;
    const { selectionStart: s, selectionEnd: e, value } = el;
    const label = value.slice(s, e) || tr('văn bản');
    const text = `[${label}](https://)`;
    const urlStart = s + label.length + 3;
    replaceRange(s, e, text, urlStart, urlStart + 8);
  };

  const toggleLine = (line: number) => {
    const lines = content.split('\n');
    lines[line] = lines[line].replace(/\[([ xX])\]/, (_m, c) => (c === ' ' ? '[x]' : '[ ]'));
    changeContent(lines.join('\n'));
  };

  const exec = (cmd: 'undo' | 'redo') => { areaRef.current?.focus(); document.execCommand(cmd); };

  const tool = 'flex size-9 shrink-0 items-center justify-center rounded-lg text-sm text-foreground/80 hover:bg-muted press-sm disabled:opacity-40';
  const starred = !!note.pinned;

  return (
    <div className="flex min-w-0 flex-1 flex-col bg-background p-2 sm:p-4">
      <div className="flex min-h-0 flex-1 flex-col rounded-xl border border-border bg-card">
        {/* Title row */}
        <div className="flex items-center gap-3 px-4 pt-4 sm:px-6 sm:pt-6">
          {onBack && <Button size="icon" variant="ghost" aria-label={tr('Quay lại danh sách')} onClick={onBack}><ChevronDownIcon className="size-4 rotate-90" /></Button>}
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-primary"><FileTextIcon className="size-5" /></span>
          <Input
            ref={titleRef}
            wrapperClassName="min-w-0 flex-1"
            className="border-transparent bg-transparent text-lg font-semibold"
            invalid={titleError}
            value={title}
            placeholder={tr('Tiêu đề...')}
            onChange={e => { setTitle(e.target.value); if (titleError) setTitleError(false); schedule({ title: e.target.value }); }}
            onBlur={() => { if (!title.trim()) setTitleError(true); }}
          />
          <Button size="icon" variant="ghost" aria-label={starred ? tr('Bỏ gắn sao') : tr('Gắn sao')} onClick={onToggleStar} className={starred ? 'text-warning' : ''}>
            <StarIcon className={`size-4 ${starred ? 'fill-current' : ''}`} />
          </Button>
          <DropdownMenu align="end" trigger={<Button size="icon" variant="ghost" aria-label={tr('Thêm')}><MoreHorizontalIcon className="size-4" /></Button>}>
            <DropdownMenuItem icon={<ShareIcon className="size-4" />} onSelect={onShare}>{tr('Chia sẻ')}</DropdownMenuItem>
            <DropdownMenuItem icon={<ClockIcon className="size-4" />} onSelect={onHistory}>{tr('Lịch sử phiên bản')}</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>{tr('Chuyển thư mục')}</DropdownMenuLabel>
            <DropdownMenuItem icon={<FolderIcon className="size-4" />} shortcut={note.folder_id == null ? <CheckIcon className="size-4" /> : undefined} onSelect={() => onMoveFolder(null)}>{tr('Thư mục gốc')}</DropdownMenuItem>
            {folders.map(f => (
              <DropdownMenuItem key={f.id} icon={<FolderIcon className="size-4" />} shortcut={note.folder_id === f.id ? <CheckIcon className="size-4" /> : undefined} onSelect={() => onMoveFolder(f.id)}>{f.name}</DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem destructive icon={<TrashIcon className="size-4" />} onSelect={onDelete}>{tr('Xoá note')}</DropdownMenuItem>
          </DropdownMenu>
        </div>

        {/* Tags + updated */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 pb-4 pt-3 sm:px-6">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            {(note.tags ?? []).map(t => (
              <span key={t.id} className="max-w-full truncate whitespace-nowrap rounded-md bg-muted px-2 py-0.5 text-13 text-muted-foreground">{t.name}</span>
            ))}
          </div>
          <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-13 text-muted-foreground">
            <CalendarIcon className="size-4" />
            {tr('Cập nhật: {{time}}', { time: formatNoteTime(note.updated_at) })}
          </span>
        </div>

        {/* Toolbar */}
        <div className="flex flex-wrap items-center gap-0.5 border-y border-border px-3 py-1.5">
          <button type="button" className={tool} aria-label={tr('Hoàn tác')} onClick={() => exec('undo')} disabled={preview}><UndoIcon className="size-4" /></button>
          <button type="button" className={tool} aria-label={tr('Làm lại')} onClick={() => exec('redo')} disabled={preview}><UndoIcon className="size-4 -scale-x-100" /></button>
          <span className="mx-1 h-5 w-px bg-border" />
          <DropdownMenu trigger={<Button size="sm" variant="ghost" rightIcon={<ChevronDownIcon className="size-4" />} disabled={preview}>{tr('Đoạn văn')}</Button>}>
            <DropdownMenuItem onSelect={() => linePrefix('')}>{tr('Đoạn văn')}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => linePrefix('# ')}>{tr('Tiêu đề 1')}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => linePrefix('## ')}>{tr('Tiêu đề 2')}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => linePrefix('### ')}>{tr('Tiêu đề 3')}</DropdownMenuItem>
          </DropdownMenu>
          <span className="mx-1 h-5 w-px bg-border" />
          <button type="button" className={`${tool} font-bold`} aria-label={tr('In đậm')} onClick={() => wrap('**', '**', tr('đậm'))} disabled={preview}>B</button>
          <button type="button" className={`${tool} italic`} aria-label={tr('In nghiêng')} onClick={() => wrap('*', '*', tr('nghiêng'))} disabled={preview}>I</button>
          <button type="button" className={`${tool} line-through`} aria-label={tr('Gạch ngang')} onClick={() => wrap('~~', '~~', tr('gạch'))} disabled={preview}>S</button>
          <span className="mx-1 h-5 w-px bg-border" />
          <button type="button" className={tool} aria-label={tr('Danh sách chấm')} onClick={() => linePrefix('- ')} disabled={preview}>•</button>
          <button type="button" className={tool} aria-label={tr('Danh sách số')} onClick={() => linePrefix(i => `${i + 1}. `)} disabled={preview}>1.</button>
          <button type="button" className={tool} aria-label={tr('Danh sách việc cần làm')} onClick={() => linePrefix('- [ ] ')} disabled={preview}><CheckIcon className="size-4" /></button>
          <button type="button" className={tool} aria-label={tr('Chèn liên kết')} onClick={insertLink} disabled={preview}><LinkIcon className="size-4" /></button>
          <button type="button" className={`${tool} font-mono`} aria-label={tr('Mã')} onClick={() => wrap('`', '`', 'code')} disabled={preview}>{'</>'}</button>
          <span className="flex-1" />
          <Button size="sm" variant={preview ? 'secondary' : 'ghost'} leftIcon={preview ? <EditIcon className="size-4" /> : <EyeIcon className="size-4" />} onClick={() => setPreview(p => !p)}>
            {preview ? tr('Sửa') : tr('Xem trước')}
          </Button>
          <button type="button" className={tool} aria-label={fullscreen ? tr('Thu nhỏ') : tr('Toàn màn hình')} onClick={() => onFullscreen(!fullscreen)}>
            {fullscreen ? <MinimizeIcon className="size-4" /> : <MaximizeIcon className="size-4" />}
          </button>
        </div>

        {/* Body */}
        {preview ? (
          <div className="min-h-0 flex-1 overflow-auto px-4 py-4 sm:px-6"><NotePreview source={content} onToggleLine={toggleLine} /></div>
        ) : (
          <textarea
            ref={areaRef}
            value={content}
            onChange={e => changeContent(e.target.value)}
            placeholder={tr('Nhập nội dung note (Markdown)...')}
            className="min-h-0 flex-1 resize-none bg-transparent px-4 py-4 sm:px-6 font-mono text-sm leading-relaxed text-foreground/90 placeholder:text-subtle-foreground focus:outline-none"
          />
        )}

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-border px-4 py-4 sm:px-6">
          <p className="flex min-w-[8rem] flex-1 items-center gap-1.5 text-13 text-muted-foreground">
            {dirty || saving
              ? tr('Đang lưu...')
              : (<><CheckIcon className="size-4" />{tr('Đã lưu lúc {{time}}', { time: formatNoteHm(savedAt) })}</>)}
          </p>
          <Button variant="secondary" onClick={cancel}>{tr('Huỷ')}</Button>
          <Button loading={saving} onClick={update}>{tr('Cập nhật')}</Button>
        </div>
      </div>
    </div>
  );
}
