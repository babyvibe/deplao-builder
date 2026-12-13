/** HRM → Phòng ban (departments) and Chức vụ (positions): flat lists, create / edit in a Dialog, delete with a confirm. */
import React, { useEffect, useState } from 'react';
import { useErpEmployeeStore } from '@/store/erp/erpEmployeeStore';
import { useErpPermissions } from '@/hooks/erp/useErpContext';
import { ConfirmDialog } from '../shared/ErpDialogs';
import {
  Badge, Button, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, DialogTitle, EmptyState, FormField, Input, NumberInput, Select, Tooltip,
} from '@/components/ui';
import { BriefcaseIcon, EditIcon, PlusIcon, TrashIcon, UsersIcon } from '@/components/common/icons';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { focusField } from './hrmShared';

function RowActions({ onEdit, onDelete, editLabel, deleteLabel }: { onEdit: () => void; onDelete: () => void; editLabel: string; deleteLabel: string }) {
  return (
    <div className="flex shrink-0 items-center gap-1">
      <Tooltip content={editLabel}>
        <Button size="icon-sm" variant="ghost" aria-label={editLabel} onClick={onEdit}><EditIcon className="size-4" /></Button>
      </Tooltip>
      <Tooltip content={deleteLabel}>
        <Button size="icon-sm" variant="ghost" className="text-destructive" aria-label={deleteLabel} onClick={onDelete}><TrashIcon className="size-4" /></Button>
      </Tooltip>
    </div>
  );
}

/** Section title row with the single primary action on the right. */
function SectionBar({ title, hint, action }: { title: React.ReactNode; hint?: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        {hint && <p className="text-13 text-muted-foreground">{hint}</p>}
      </div>
      {action}
    </div>
  );
}

// ── Departments ──────────────────────────────────────────────────────────────

export function DepartmentsTab() {
  const perms = useErpPermissions();
  const { departments, loadDepartments, createDepartment, updateDepartment, deleteDepartment } = useErpEmployeeStore();
  const [editing, setEditing] = useState<{ id?: number; name: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<any | null>(null);
  const canManage = perms.can('department.manage');

  useEffect(() => { loadDepartments(); }, []);

  return (
    <div className="space-y-6">
      <SectionBar
        title={trx('Phòng ban ({{count}})', { count: departments.length })}
        action={canManage && <Button leftIcon={<PlusIcon className="size-4" />} onClick={() => setEditing({ name: '' })}>{tr('Thêm phòng ban…')}</Button>}
      />
      {departments.length === 0 ? (
        <EmptyState
          icon={<UsersIcon className="size-6" />}
          title={tr('Chưa có phòng ban')}
          action={canManage ? <Button leftIcon={<PlusIcon className="size-4" />} onClick={() => setEditing({ name: '' })}>{tr('Thêm phòng ban…')}</Button> : undefined}
        />
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-3">
          {departments.map(d => (
            <div key={d.id} className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card p-6">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">{d.name}</p>
                {d.description && <p className="truncate text-13 text-muted-foreground">{d.description}</p>}
                <p className="mt-1 text-13 text-subtle-foreground">{trx('{{v1}} nhân sự', { v1: (d as any).employeeCount ?? 0 })}</p>
              </div>
              {canManage && (
                <RowActions
                  editLabel={tr('Sửa phòng ban')}
                  deleteLabel={tr('Xóa phòng ban')}
                  onEdit={() => setEditing({ id: d.id, name: d.name })}
                  onDelete={() => setDeleteTarget(d)}
                />
              )}
            </div>
          ))}
        </div>
      )}

      {editing && (
        <NameDialog
          title={editing.id ? tr('Sửa phòng ban') : tr('Tạo phòng ban')}
          label={tr('Tên phòng ban')}
          submitLabel={editing.id ? tr('Lưu') : tr('Tạo')}
          initial={editing.name}
          onClose={() => setEditing(null)}
          onSubmit={async (name) => {
            if (editing.id) { if (name !== editing.name) await updateDepartment(editing.id, { name }); }
            else await createDepartment({ name });
            setEditing(null);
          }}
        />
      )}
      {deleteTarget && (
        <ConfirmDialog
          message={tr('Xóa phòng ban "{{name}}"?', { name: deleteTarget.name })}
          confirmLabel={tr('Xoá')}
          onConfirm={async () => { await deleteDepartment(deleteTarget.id); setDeleteTarget(null); }}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}

/** One required name field in a dialog (department create / rename). */
function NameDialog({ title, label, submitLabel, initial, onClose, onSubmit }: {
  title: string; label: string; submitLabel: string; initial: string; onClose: () => void; onSubmit: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const validate = () => (name.trim() ? '' : tr('Nhập tên.'));
  const submit = async () => {
    const message = validate();
    setError(message);
    if (message) { focusField('erp-hrm-name'); return; }
    setSaving(true);
    try { await onSubmit(name.trim()); } finally { setSaving(false); }
  };
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }} size="sm" dirty={name.trim() !== initial.trim()}>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogClose />
      </DialogHeader>
      <DialogBody>
        <FormField label={label} htmlFor="erp-hrm-name" error={error} required>
          <Input
            id="erp-hrm-name"
            autoFocus
            invalid={!!error}
            value={name}
            onChange={e => setName(e.target.value)}
            onBlur={() => setError(validate())}
            onKeyDown={e => { if (e.key === 'Enter') void submit(); }}
          />
        </FormField>
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" onClick={onClose}>{tr('Huỷ')}</Button>
        <Button loading={saving} onClick={() => { void submit(); }}>{submitLabel}</Button>
      </DialogFooter>
    </Dialog>
  );
}

// ── Positions ────────────────────────────────────────────────────────────────

export function PositionsTab() {
  const perms = useErpPermissions();
  const { positions, departments, loadPositions, loadDepartments, createPosition, updatePosition, deletePosition } = useErpEmployeeStore();
  const [editing, setEditing] = useState<{ id?: number; name: string; departmentId: string; level: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<any | null>(null);
  const canManage = perms.can('position.manage');

  useEffect(() => { loadPositions(); loadDepartments(); }, []);

  return (
    <div className="space-y-6">
      <SectionBar
        title={trx('Chức vụ ({{count}})', { count: positions.length })}
        hint={tr('Quản lý danh mục chức vụ để gán nhanh cho hồ sơ nhân sự ERP.')}
        action={canManage && <Button leftIcon={<PlusIcon className="size-4" />} onClick={() => setEditing({ name: '', departmentId: '', level: '0' })}>{tr('Thêm chức vụ…')}</Button>}
      />
      {positions.length === 0 ? (
        <EmptyState
          icon={<BriefcaseIcon className="size-6" />}
          title={tr('Chưa có chức vụ nào')}
          action={canManage ? <Button leftIcon={<PlusIcon className="size-4" />} onClick={() => setEditing({ name: '', departmentId: '', level: '0' })}>{tr('Thêm chức vụ…')}</Button> : undefined}
        />
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-3">
          {positions.map(position => (
            <div key={position.id} className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card p-6">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">{position.name}</p>
                <p className="mt-1 flex flex-wrap items-center gap-1.5 text-13 text-muted-foreground">
                  <span className="truncate">{departments.find(d => d.id === position.department_id)?.name || tr('Toàn công ty')}</span>
                  <Badge size="sm">{trx('Cấp {{v1}}', { v1: position.level ?? 0 })}</Badge>
                </p>
              </div>
              {canManage && (
                <RowActions
                  editLabel={tr('Sửa chức vụ')}
                  deleteLabel={tr('Xóa chức vụ')}
                  onEdit={() => setEditing({ id: position.id, name: position.name, departmentId: position.department_id ? String(position.department_id) : '', level: String(position.level ?? 0) })}
                  onDelete={() => setDeleteTarget(position)}
                />
              )}
            </div>
          ))}
        </div>
      )}

      {editing && (
        <PositionDialog
          value={editing}
          departments={departments}
          onClose={() => setEditing(null)}
          onSubmit={async (next) => {
            const payload = { name: next.name, department_id: next.departmentId ? Number(next.departmentId) : null, level: Number(next.level || 0) };
            if (editing.id) await updatePosition(editing.id, payload);
            else await createPosition(payload);
            setEditing(null);
          }}
        />
      )}
      {deleteTarget && (
        <ConfirmDialog
          message={tr('Xóa chức vụ "{{name}}"?', { name: deleteTarget.name })}
          confirmLabel={tr('Xoá')}
          onConfirm={async () => { await deletePosition(deleteTarget.id); setDeleteTarget(null); }}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}

function PositionDialog({ value, departments, onClose, onSubmit }: {
  value: { id?: number; name: string; departmentId: string; level: string };
  departments: any[];
  onClose: () => void;
  onSubmit: (value: { name: string; departmentId: string; level: string }) => Promise<void>;
}) {
  const [form, setForm] = useState(value);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const validate = () => (form.name.trim() ? '' : tr('Nhập tên chức vụ.'));
  const submit = async () => {
    const message = validate();
    setError(message);
    if (message) { focusField('erp-hrm-position-name'); return; }
    setSaving(true);
    try { await onSubmit({ ...form, name: form.name.trim() }); } finally { setSaving(false); }
  };
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }} size="sm" dirty={JSON.stringify(form) !== JSON.stringify(value)}>
      <DialogHeader>
        <DialogTitle>{value.id ? tr('Sửa chức vụ') : tr('Tạo chức vụ')}</DialogTitle>
        <DialogClose />
      </DialogHeader>
      <DialogBody className="space-y-[1.375rem]">
        <FormField label={tr('Tên chức vụ')} htmlFor="erp-hrm-position-name" error={error} required>
          <Input
            id="erp-hrm-position-name"
            autoFocus
            invalid={!!error}
            value={form.name}
            onChange={e => setForm({ ...form, name: e.target.value })}
            onBlur={() => setError(validate())}
          />
        </FormField>
        <FormField label={tr('Phòng ban')} htmlFor="erp-hrm-position-department">
          <Select id="erp-hrm-position-department" value={form.departmentId} onChange={e => setForm({ ...form, departmentId: e.target.value })}>
            <option value="">{tr('Toàn công ty')}</option>
            {departments.map((department: any) => <option key={department.id} value={department.id}>{department.name}</option>)}
          </Select>
        </FormField>
        <FormField label={tr('Cấp bậc')} htmlFor="erp-hrm-position-level">
          <NumberInput id="erp-hrm-position-level" group={false} maxDigits={3} value={form.level} onChange={level => setForm({ ...form, level })} />
        </FormField>
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" onClick={onClose}>{tr('Huỷ')}</Button>
        <Button loading={saving} onClick={() => { void submit(); }}>{value.id ? tr('Lưu') : tr('Tạo')}</Button>
      </DialogFooter>
    </Dialog>
  );
}
