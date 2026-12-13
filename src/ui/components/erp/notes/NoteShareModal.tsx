import React, { useEffect, useMemo, useState } from 'react';
import DataAccessor from '@/lib/data/DataAccessor';
import { useAppStore } from '@/store/app/appStore';
import { useErpEmployeeStore } from '@/store/erp/erpEmployeeStore';
import { withErpDeniedNotice } from '@/store/erp/erpStoreHelpers';
import type { ErpNote, NoteShareScope, NoteSharePermission } from '../../../../models/erp';
import { EmployeeAvatar } from '../shared/ErpBadges';
import PageLoading from '@/components/common/PageLoading';
import { GlobeIcon, LockIcon, UsersIcon } from '@/components/common/icons';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import {
  Button, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, DialogTitle, Input, Select,
} from '@/components/ui';


interface Props {
  note: ErpNote;
  onClose: () => void;
  onSaved?: () => void;
}

interface Row { employeeId: string; permission: NoteSharePermission }

export default function NoteShareModal({ note, onClose, onSaved }: Props) {
  const profiles = useErpEmployeeStore(s => s.profiles);
  const loadProfiles = useErpEmployeeStore(s => s.loadProfiles);
  const showNotification = useAppStore(s => s.showNotification);

  const [scope, setScope] = useState<NoteShareScope>(note.share_scope ?? 'private');
  const [rows, setRows] = useState<Row[]>([]);
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!profiles.length) loadProfiles();
    (async () => {
      const res: any = await DataAccessor.erpNoteShares(note.id);
      if (res?.success) {
        setRows((res.shares ?? []).map((s: any) => ({
          employeeId: s.employee_id, permission: s.permission,
        })));
      }
      setLoading(false);
    })();
  }, [note.id]);

  const selectedIds = useMemo(() => new Set(rows.map(r => r.employeeId)), [rows]);
  const candidates = useMemo(() => {
    const q = search.trim().toLowerCase();
    return profiles
      .filter((p: any) => !selectedIds.has(p.employee_id))
      .filter((p: any) => !q || (p.full_name ?? p.display_name ?? p.employee_id).toLowerCase().includes(q))
      .slice(0, 20);
  }, [profiles, search, selectedIds]);

  const add = (id: string) => setRows(r => [...r, { employeeId: id, permission: 'read' }]);
  const remove = (id: string) => setRows(r => r.filter(x => x.employeeId !== id));
  const setPerm = (id: string, p: NoteSharePermission) =>
    setRows(r => r.map(x => x.employeeId === id ? { ...x, permission: p } : x));

  const save = async () => {
    setSaving(true);
    try {
      // Employee: share the note up to the owner (REST): the recipient gets a notification, and the note appears in their list
      const res: any = withErpDeniedNotice(await DataAccessor.erpShareNote(note.id, scope, scope === 'custom' ? rows : []));
      if (res && res.success === false) {
        showNotification(res.error || tr('Không lưu được chia sẻ'), 'error');
        return;
      }
      onSaved?.();
      onClose();
    } finally { setSaving(false); }
  };

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }} size="md" className="max-h-[80vh]">
      <DialogHeader>
        <DialogTitle>{tr('Chia sẻ note')}</DialogTitle>
        <DialogClose />
      </DialogHeader>
      <DialogBody className="flex min-h-0 flex-col">
        <p className="text-xs text-muted-foreground mb-4 truncate">"{note.title}"</p>

        {/* Scope picker */}
        <div className="grid grid-cols-3 gap-2 mb-4">
          {(['private', 'workspace', 'custom'] as NoteShareScope[]).map(s => (
            <button
              key={s}
              onClick={() => setScope(s)}
              className={`press h-10 rounded-lg text-sm border transition-colors ${
                scope === s
                  ? 'bg-primary/10 border-primary text-primary'
                  : 'border-input text-muted-foreground hover:bg-muted'
              }`}
            >
              {s === 'private' ? <>{trx('<0/> Riêng tư', { 0: <LockIcon className="w-4 h-4 inline" /> })}</> : s === 'workspace' ? <>{trx('<0/> Toàn workspace', { 0: <GlobeIcon className="w-4 h-4 inline" /> })}</> : <>{trx('<0/> Tuỳ chọn', { 0: <UsersIcon className="w-4 h-4 inline" /> })}</>}
            </button>
          ))}
        </div>

        {/* Custom list */}
        {scope === 'custom' && (
          <div className="flex-1 flex flex-col min-h-0 border border-border rounded-lg overflow-hidden">
            <div className="p-2 border-b border-border bg-card">
              <Input controlSize="sm"
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder={tr('Tìm nhân viên để thêm...')}
              />
              {search && candidates.length > 0 && (
                <div className="mt-1 max-h-32 overflow-y-auto space-y-0.5">
                  {candidates.map((p: any) => (
                    <button
                      key={p.employee_id}
                      onClick={() => { add(p.employee_id); setSearch(''); }}
                      className="w-full flex items-center gap-2 px-2 py-1 hover:bg-muted rounded text-left"
                    >
                      <EmployeeAvatar employeeId={p.employee_id} size={20} />
                      <span className="text-xs text-foreground truncate">{p.full_name ?? p.display_name ?? p.employee_id}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="flex-1 overflow-y-auto">
              {loading && <PageLoading variant="inline" size="sm" />}
              {!loading && rows.length === 0 && (
                <p className="text-xs text-muted-foreground p-3 text-center">{tr('Chưa chia sẻ với ai. Gõ tên để thêm.')}</p>
              )}
              {rows.map(r => (
                <div key={r.employeeId} className="flex items-center gap-2 px-3 py-2 border-b border-border/40 last:border-b-0">
                  <EmployeeAvatar employeeId={r.employeeId} size={24} showName />
                  <span className="flex-1" />
                  <Select controlSize="sm"
                    value={r.permission}
                    onChange={e => setPerm(r.employeeId, e.target.value as NoteSharePermission)}
                  >
                    <option value="read">{tr('Xem')}</option>
                    <option value="edit">{tr('Sửa')}</option>
                  </Select>
                  <button onClick={() => remove(r.employeeId)} className="text-muted-foreground hover:text-destructive text-sm" aria-label={tr('Xoá')}>×</button>
                </div>
              ))}
            </div>
          </div>
        )}

        {scope !== 'custom' && (
          <p className="text-xs text-muted-foreground italic p-2">
            {scope === 'private'
              ? tr('Chỉ bạn thấy note này.')
              : tr('Tất cả thành viên workspace có thể xem (chỉ người tạo được sửa).')}
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" onClick={onClose}>{tr('Huỷ')}</Button>
        <Button loading={saving} onClick={save}>{tr('Lưu')}</Button>
      </DialogFooter>
    </Dialog>
  );
}
