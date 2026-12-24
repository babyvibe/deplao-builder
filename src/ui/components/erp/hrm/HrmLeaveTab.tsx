/** HRM → Nghỉ phép (leave): filters, my requests, approval queue, create dialog, reject-reason dialog. */
import React, { useEffect, useMemo, useState } from 'react';
import { useErpEmployeeStore } from '@/store/erp/erpEmployeeStore';
import { useErpPermissions } from '@/hooks/erp/useErpContext';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import {
  Badge, Button, DateInput, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, DialogTitle, EmptyState, FormField, Select, Textarea, type BadgeVariant,
} from '@/components/ui';
import { CalendarIcon, PlusIcon } from '@/components/common/icons';
import {
  ERP_DATE_FILTER_OPTIONS, getDefaultCustomRange, resolveErpDateRange, type ErpDateFilterPreset,
} from '../shared/erpDateFilters';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import {
  ERP_ROLE_OPTIONS, FILTER_SELECT, FilterBar, PersonCell, STICKY_END, TD, TH, TableFrame, buildEmployeeMetaMap, focusField, formatDateCell, getRoleLabel, matchEmployeeMeta,
} from './hrmShared';

const LEAVE_TYPE_LABELS: Record<string, string> = {
  annual: tr('Nghỉ phép năm'),
  sick: tr('Nghỉ ốm'),
  unpaid: tr('Nghỉ không lương'),
  other: tr('Khác'),
};

const STATUS_BADGE: Record<string, { variant: BadgeVariant; label: string }> = {
  approved: { variant: 'success', label: tr('Đã duyệt') },
  rejected: { variant: 'destructive', label: tr('Đã từ chối') },
  cancelled: { variant: 'default', label: tr('Đã huỷ') },
  pending: { variant: 'warning', label: tr('Chờ duyệt') },
};

export default function HrmLeaveTab({ openCreate, onCreateConsumed }: { openCreate?: boolean; onCreateConsumed?: () => void }) {
  const perms = useErpPermissions();
  const {
    myLeaves, pendingLeaves, profiles, departments, positions, loadMyLeaves, loadPendingLeaves, loadProfiles, loadDepartments, loadPositions, createLeave, decideLeave, cancelLeave,
  } = useErpEmployeeStore();
  const { employees, loadEmployees } = useEmployeeStore();
  const [creating, setCreating] = useState(false);
  const [rejectTarget, setRejectTarget] = useState<number | null>(null);
  const canApprove = perms.can('leave.approve');
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [positionFilter, setPositionFilter] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [createdDateFilter, setCreatedDateFilter] = useState<ErpDateFilterPreset>('last30');
  const [customCreatedRange, setCustomCreatedRange] = useState(() => getDefaultCustomRange());

  const employeeMeta = useMemo(() => buildEmployeeMetaMap(employees, profiles, departments, positions), [departments, employees, positions, profiles]);
  const createdRange = useMemo(() => resolveErpDateRange(createdDateFilter, customCreatedRange), [createdDateFilter, customCreatedRange]);

  useEffect(() => {
    loadProfiles(); loadDepartments(); loadPositions(); loadEmployees(); loadMyLeaves();
    if (canApprove) loadPendingLeaves();
  }, [canApprove]);

  useEffect(() => {
    if (!openCreate) return;
    setCreating(true);
    onCreateConsumed?.();
  }, [openCreate]);

  const filterLeaves = (rows: any[]) => rows.filter(leave => {
    if (!matchEmployeeMeta(employeeMeta.get(leave.requester_id), { departmentId: departmentFilter, positionId: positionFilter, role: roleFilter })) return false;
    return !createdRange || (leave.created_at >= createdRange.from && leave.created_at <= createdRange.to);
  });

  const filteredMyLeaves = useMemo(() => filterLeaves(myLeaves), [createdRange, departmentFilter, employeeMeta, myLeaves, positionFilter, roleFilter]);
  const filteredPendingLeaves = useMemo(() => filterLeaves(pendingLeaves), [createdRange, departmentFilter, employeeMeta, pendingLeaves, positionFilter, roleFilter]);

  return (
    <div className="space-y-6">
      <FilterBar count={trx('{{count}}{{v1}} bản ghi hiển thị', { count: filteredMyLeaves.length, v1: canApprove ? ` / ${filteredPendingLeaves.length}` : '' })}>
        <Select controlSize="sm" wrapperClassName={FILTER_SELECT} value={departmentFilter} onChange={e => setDepartmentFilter(e.target.value)} aria-label={tr('Phòng ban')}>
          <option value="">{tr('Tất cả phòng ban')}</option>
          {departments.map((department: any) => <option key={department.id} value={department.id}>{department.name}</option>)}
        </Select>
        <Select controlSize="sm" wrapperClassName={FILTER_SELECT} value={positionFilter} onChange={e => setPositionFilter(e.target.value)} aria-label={tr('Chức vụ')}>
          <option value="">{tr('Tất cả chức vụ')}</option>
          {positions.map((position: any) => <option key={position.id} value={position.id}>{position.name}</option>)}
        </Select>
        <Select controlSize="sm" wrapperClassName={FILTER_SELECT} value={roleFilter} onChange={e => setRoleFilter(e.target.value)} aria-label={tr('Role ERP')}>
          <option value="">{tr('Tất cả role ERP')}</option>
          {ERP_ROLE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          <option value="unassigned">{tr('Chưa gán role')}</option>
        </Select>
        <Select controlSize="sm" wrapperClassName={FILTER_SELECT} value={createdDateFilter} onChange={e => setCreatedDateFilter(e.target.value as ErpDateFilterPreset)} aria-label={tr('Ngày tạo đơn')}>
          {ERP_DATE_FILTER_OPTIONS.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
        </Select>
        {createdDateFilter === 'custom' && (
          <>
            <DateInput type="date" controlSize="sm" wrapperClassName="w-40 max-w-full" aria-label={tr('Từ')} value={customCreatedRange.from} onChange={e => setCustomCreatedRange(range => ({ ...range, from: e.target.value }))} />
            <DateInput type="date" controlSize="sm" wrapperClassName="w-40 max-w-full" aria-label={tr('Đến')} value={customCreatedRange.to} onChange={e => setCustomCreatedRange(range => ({ ...range, to: e.target.value }))} />
          </>
        )}
      </FilterBar>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-foreground">{tr('Đơn nghỉ phép của tôi')}</h3>
          <Button leftIcon={<PlusIcon className="size-4" />} onClick={() => setCreating(true)}>{tr('Tạo đơn…')}</Button>
        </div>
        <LeaveTable rows={filteredMyLeaves} onCancel={cancelLeave} getEmployeeMeta={employeeMeta} />
      </section>

      {canApprove && (
        <section className="space-y-3">
          <h3 className="text-sm font-semibold text-foreground">{trx('Đơn chờ duyệt ({{count}})', { count: filteredPendingLeaves.length })}</h3>
          <LeaveTable rows={filteredPendingLeaves} showActor approvable onApprove={(id: number) => decideLeave(id, 'approved')} onReject={(id: number) => setRejectTarget(id)} getEmployeeMeta={employeeMeta} />
        </section>
      )}

      {creating && <LeaveCreateDialog onClose={() => setCreating(false)} onSubmit={async (input) => { await createLeave(input); setCreating(false); }} />}
      {rejectTarget !== null && (
        <RejectDialog
          onClose={() => setRejectTarget(null)}
          onSubmit={async (note) => { await decideLeave(rejectTarget, 'rejected', note); setRejectTarget(null); }}
        />
      )}
    </div>
  );
}

function LeaveTable({ rows, showActor, approvable, onApprove, onReject, onCancel, getEmployeeMeta }: any) {
  return (
    <TableFrame minWidth={showActor ? '52rem' : '44rem'}>
      <thead className="border-b border-border">
        <tr>
          {showActor && <th className={TH}>{tr('Người gửi')}</th>}
          <th className={TH}>{tr('Loại')}</th>
          <th className={TH}>{tr('Ngày tạo')}</th>
          <th className={TH}>{tr('Từ')}</th>
          <th className={TH}>{tr('Đến')}</th>
          <th className={TH}>{tr('Lý do')}</th>
          <th className={TH}>{tr('Trạng thái')}</th>
          <th className={`${TH} ${STICKY_END}`}><span className="sr-only">{tr('Thao tác')}</span></th>
        </tr>
      </thead>
      <tbody className="divide-y divide-border">
        {(rows || []).map((l: any) => {
          const meta = getEmployeeMeta?.get?.(l.requester_id);
          const status = STATUS_BADGE[l.status] ?? { variant: 'default' as BadgeVariant, label: l.status };
          return (
            <tr key={l.id} className="group text-foreground hover:bg-muted/40">
              {showActor && (
                <td className={TD}>
                  <PersonCell
                    name={meta?.name || l.requester_id}
                    caption={`${meta?.departmentName || tr('Chưa gán phòng ban')} · ${meta?.positionName || tr('Chưa gán chức vụ')} · ${getRoleLabel(meta?.role)}`}
                  />
                </td>
              )}
              <td className={TD}>{LEAVE_TYPE_LABELS[l.leave_type] ?? l.leave_type}</td>
              <td className={TD}>{formatDateCell(l.created_at)}</td>
              <td className={TD}>{l.start_date}</td>
              <td className={TD}>{l.end_date}</td>
              <td className={`${TD} max-w-[12.5rem] truncate`} title={l.reason}>{l.reason}</td>
              <td className={TD}><Badge size="sm" variant={status.variant} dot>{status.label}</Badge></td>
              <td className={`${TD} ${STICKY_END} group-hover:bg-muted text-right`}>
                <div className="flex items-center justify-end gap-1">
                  {approvable && l.status === 'pending' && (
                    <>
                      <Button size="sm" variant="secondary" onClick={() => onReject(l.id)}>{tr('Từ chối')}</Button>
                      <Button size="sm" onClick={() => onApprove(l.id)}>{tr('Duyệt')}</Button>
                    </>
                  )}
                  {!approvable && l.status === 'pending' && (
                    <Button size="sm" variant="ghost" onClick={() => onCancel(l.id)}>{tr('Huỷ đơn')}</Button>
                  )}
                </div>
              </td>
            </tr>
          );
        })}
        {(!rows || rows.length === 0) && (
          <tr><td colSpan={showActor ? 8 : 7}><EmptyState compact icon={<CalendarIcon className="size-6" />} title={tr('Không có đơn nào')} /></td></tr>
        )}
      </tbody>
    </TableFrame>
  );
}

function LeaveCreateDialog({ onClose, onSubmit }: { onClose: () => void; onSubmit: (input: any) => Promise<void> }) {
  const today = new Date().toISOString().slice(0, 10);
  const [form, setForm] = useState({ leave_type: 'annual', start_date: today, end_date: today, reason: '' });
  const [errors, setErrors] = useState<{ end?: string; reason?: string }>({});
  const [saving, setSaving] = useState(false);

  const checkEnd = () => (form.end_date && form.start_date && form.end_date < form.start_date ? tr('Ngày kết thúc phải sau ngày bắt đầu.') : '');
  const checkReason = () => (form.reason.trim() ? '' : tr('Nhập lý do nghỉ.'));

  const submit = async () => {
    const next = { end: checkEnd(), reason: checkReason() };
    setErrors(next);
    if (next.end) { focusField('erp-leave-end'); return; }
    if (next.reason) { focusField('erp-leave-reason'); return; }
    setSaving(true);
    try { await onSubmit(form); } finally { setSaving(false); }
  };

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }} size="md" dirty={!!form.reason.trim()}>
      <DialogHeader>
        <DialogTitle>{tr('Tạo đơn nghỉ phép')}</DialogTitle>
        <DialogClose />
      </DialogHeader>
      <DialogBody className="space-y-[1.375rem]">
        <FormField label={tr('Loại')} htmlFor="erp-leave-type">
          <Select id="erp-leave-type" value={form.leave_type} onChange={e => setForm({ ...form, leave_type: e.target.value })}>
            {Object.entries(LEAVE_TYPE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </Select>
        </FormField>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-4">
          <FormField label={tr('Từ ngày')} htmlFor="erp-leave-start">
            <DateInput id="erp-leave-start" value={form.start_date} onChange={e => setForm({ ...form, start_date: e.target.value })} />
          </FormField>
          <FormField label={tr('Đến ngày')} htmlFor="erp-leave-end" error={errors.end}>
            <DateInput
              id="erp-leave-end"
              invalid={!!errors.end}
              value={form.end_date}
              onChange={e => setForm({ ...form, end_date: e.target.value })}
              onBlur={() => setErrors(current => ({ ...current, end: checkEnd() }))}
            />
          </FormField>
        </div>
        <FormField label={tr('Lý do')} htmlFor="erp-leave-reason" error={errors.reason} required>
          <Textarea
            id="erp-leave-reason"
            rows={3}
            invalid={!!errors.reason}
            value={form.reason}
            onChange={e => setForm({ ...form, reason: e.target.value })}
            onBlur={() => setErrors(current => ({ ...current, reason: checkReason() }))}
          />
        </FormField>
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" onClick={onClose}>{tr('Huỷ')}</Button>
        <Button loading={saving} onClick={() => { void submit(); }}>{tr('Gửi đơn')}</Button>
      </DialogFooter>
    </Dialog>
  );
}

/** Reason is optional: the approver may reject without a note. */
function RejectDialog({ onClose, onSubmit }: { onClose: () => void; onSubmit: (note: string) => Promise<void> }) {
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }} size="sm" dirty={!!note.trim()}>
      <DialogHeader>
        <DialogTitle>{tr('Từ chối đơn nghỉ phép')}</DialogTitle>
        <DialogClose />
      </DialogHeader>
      <DialogBody>
        <FormField label={tr('Lý do từ chối?')} htmlFor="erp-leave-reject-note">
          <Textarea id="erp-leave-reject-note" autoFocus rows={3} value={note} onChange={e => setNote(e.target.value)} />
        </FormField>
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" onClick={onClose}>{tr('Huỷ')}</Button>
        <Button
          variant="destructive"
          loading={saving}
          onClick={async () => { setSaving(true); try { await onSubmit(note.trim()); } finally { setSaving(false); } }}
        >
          {tr('Từ chối')}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
