import React, { useEffect, useRef, useState } from 'react';
import DataAccessor from '@/lib/data/DataAccessor';
import { withErpDeniedNotice } from '@/store/erp/erpStoreHelpers';
import type { ErpNote, ErpNoteVersion } from '../../../../models/erp';
import { EmployeeAvatar } from '../shared/ErpBadges';
import { ConfirmDialog } from '../shared/ErpDialogs';
import PageLoading from '@/components/common/PageLoading';
import { tr } from '../../../../shared/i18n';
import { formatNoteTime } from './noteUtils';
import { trx } from '@/lib/i18n/trx';
import { Button, Dialog, DialogBody, DialogClose, DialogHeader, DialogTitle } from '@/components/ui';

interface Props {
  note: ErpNote;
  onClose: () => void;
  onRestored?: (note: ErpNote) => void;
}

export default function NoteVersionHistory({ note, onClose, onRestored }: Props) {
  const [versions, setVersions] = useState<ErpNoteVersion[]>([]);
  const [active, setActive] = useState<ErpNoteVersion | null>(null);
  const [loading, setLoading] = useState(true);
  const [restoreTarget, setRestoreTarget] = useState<ErpNoteVersion | null>(null);
  const [restoring, setRestoring] = useState(false);

  const bodyRef = useRef<HTMLDivElement>(null);
  const [stacked, setStacked] = useState(false);
  // Stack the list above the preview when the dialog is narrow (measured in rem, so it follows the font scale).
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const measure = () => {
      const root = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setStacked(el.clientWidth / root < 38);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    (async () => {
      const res: any = await DataAccessor.erpNoteVersions(note.id);
      if (res?.success) {
        const list = (res.versions ?? []) as ErpNoteVersion[];
        setVersions(list);
        if (list.length) setActive(list[0]);
      }
      setLoading(false);
    })();
  }, [note.id]);

  const doRestore = async () => {
    if (!restoreTarget) return;
    setRestoring(true);
    try {
      const res: any = withErpDeniedNotice(await DataAccessor.erpRestoreNoteVersion(restoreTarget.id, note.id));
      if (res?.success && res.note) onRestored?.(res.note);
      setRestoreTarget(null);
      onClose();
    } finally { setRestoring(false); }
  };

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }} size="xl" className="h-[35rem] max-h-[85vh]">
      <DialogHeader>
        <div className="min-w-0">
          <DialogTitle>{tr('Lịch sử phiên bản')}</DialogTitle>
          <p className="text-xs text-muted-foreground truncate max-w-full">"{note.title}"</p>
        </div>
        <DialogClose />
      </DialogHeader>

      <DialogBody ref={bodyRef} className={`flex min-h-0 flex-1 p-0 ${stacked ? 'flex-col' : 'flex-row'}`}>
        {/* Version list */}
        <div className={`shrink-0 overflow-y-auto border-border/60 bg-background/40 ${stacked ? 'max-h-40 w-full border-b' : 'w-60 border-r'}`}>
          {loading && <PageLoading variant="inline" size="sm" />}
          {!loading && versions.length === 0 && (
            <p className="text-xs text-muted-foreground p-3 text-center">{tr('Chưa có phiên bản nào.')}</p>
          )}
          {versions.map(v => {
            const isActive = active?.id === v.id;
            return (
              <button
                key={v.id}
                onClick={() => setActive(v)}
                className={`w-full text-left px-3 py-2.5 border-b border-border/40 transition-colors ${
                  isActive ? 'bg-primary/10 border-l-2 border-l-primary' : 'hover:bg-muted/30'
                }`}
              >
                <div className="flex items-center gap-1.5 mb-0.5">
                  <EmployeeAvatar employeeId={v.editor_id} size={18} />
                  <span className="text-11 text-foreground/80 truncate">{v.editor_id}</span>
                </div>
                <p className="text-10 text-muted-foreground">
                  {formatNoteTime(v.created_at)}
                </p>
              </button>
            );
          })}
        </div>

        {/* Preview */}
        <div className="flex-1 flex flex-col min-w-0">
          {active ? (
            <>
              <div className="px-6 py-3 border-b border-border/40 flex items-center justify-between flex-shrink-0">
                <p className="text-xs text-muted-foreground">
                  {trx('{{v1}} · {{count}} ký tự', { v1: formatNoteTime(active.created_at), count: active.content_snapshot.length })}
                </p>
                <Button size="sm" onClick={() => setRestoreTarget(active)}>
                  {tr('Khôi phục phiên bản này')}
                </Button>
              </div>
              <pre className="flex-1 overflow-auto px-6 py-4 text-13 text-foreground/80 whitespace-pre-wrap font-mono leading-relaxed">
                {active.content_snapshot}
              </pre>
            </>
          ) : (
            <div className="flex-1 flex items-center justify-center text-muted-foreground text-sm">
              {tr('Chọn phiên bản ở cột trái để xem')}
            </div>
          )}
        </div>
      </DialogBody>

      {restoreTarget && (
        <ConfirmDialog
          message={tr('Khôi phục note về phiên bản lúc {{v1}}? Nội dung hiện tại sẽ được snapshot trước khi ghi đè.', { v1: formatNoteTime(restoreTarget.created_at) })}
          confirmLabel={restoring ? tr('Đang khôi phục...') : tr('Khôi phục')}
          danger={false}
          onConfirm={doRestore}
          onCancel={() => setRestoreTarget(null)}
        />
      )}
    </Dialog>
  );
}
