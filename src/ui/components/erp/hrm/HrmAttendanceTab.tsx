/** HRM → Chấm công (attendance): today's check-in card, filter bar, timesheet table. */
import React, { useEffect, useMemo, useState } from 'react';
import { useErpEmployeeStore } from '@/store/erp/erpEmployeeStore';
import { useErpPermissions, useCurrentEmployeeId } from '@/hooks/erp/useErpContext';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { Button, DateInput, EmptyState, SegmentedControl, Select } from '@/components/ui';
import { ClockIcon } from '@/components/common/icons';
import {
  ERP_DATE_FILTER_OPTIONS, getDefaultCustomRange, resolveErpDateRange, toDateInputValue, type ErpDateFilterPreset,
} from '../shared/erpDateFilters';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import {
  ERP_ROLE_OPTIONS, FILTER_SELECT, FilterBar, PersonCell, TD, TH, TableFrame, buildEmployeeMetaMap, getRoleLabel, matchEmployeeMeta,
} from './hrmShared';

export default function HrmAttendanceTab() {
  const perms = useErpPermissions();
  const eid = useCurrentEmployeeId();
  const canViewOthers = perms.can('attendance.view_others');
  const {
    profiles, departments, positions, loadProfiles, loadDepartments, loadPositions, todayAttendance, loadTodayAttendance, checkIn, checkOut, attendanceList, loadAttendance,
  } = useErpEmployeeStore();
  const { employees, loadEmployees } = useEmployeeStore();
  const [scope, setScope] = useState<'mine' | 'all'>(canViewOthers ? 'all' : 'mine');
  const [employeeFilter, setEmployeeFilter] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [positionFilter, setPositionFilter] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [dateFilter, setDateFilter] = useState<ErpDateFilterPreset>('last30');
  const [customDateRange, setCustomDateRange] = useState(() => getDefaultCustomRange());

  const activeDateRange = useMemo(() => resolveErpDateRange(dateFilter, customDateRange), [customDateRange, dateFilter]);
  const dateRangeParams = useMemo(() => {
    if (!activeDateRange) return null;
    return { from: toDateInputValue(activeDateRange.from), to: toDateInputValue(activeDateRange.to) };
  }, [activeDateRange]);

  const employeeMeta = useMemo(() => buildEmployeeMetaMap(employees, profiles, departments, positions), [departments, employees, positions, profiles]);
  const employeeOptions = useMemo(() => Array.from(employeeMeta.values()).sort((a, b) => a.name.localeCompare(b.name, 'vi')), [employeeMeta]);

  const getEmpName = (id: string) => id === 'boss' ? 'Boss' : employees.find((e: any) => e.employee_id === id)?.display_name || id;

  useEffect(() => {
    loadTodayAttendance(); loadProfiles(); loadDepartments(); loadPositions(); loadEmployees();
  }, []);

  useEffect(() => {
    if (!canViewOthers && scope !== 'mine') setScope('mine');
  }, [canViewOthers, scope]);

  useEffect(() => {
    if (!dateRangeParams) return;
    const filter = canViewOthers && scope === 'all'
      ? (employeeFilter ? { employeeId: employeeFilter, from: dateRangeParams.from, to: dateRangeParams.to } : { all: true, from: dateRangeParams.from, to: dateRangeParams.to })
      : { employeeId: employeeFilter || eid, from: dateRangeParams.from, to: dateRangeParams.to };
    loadAttendance(filter as any);
  }, [eid, canViewOthers, scope, employeeFilter, dateRangeParams?.from, dateRangeParams?.to]);

  const filteredAttendanceList = useMemo(() => attendanceList.filter(entry => matchEmployeeMeta(employeeMeta.get(entry.employee_id), {
    departmentId: departmentFilter, positionId: positionFilter, role: roleFilter,
  })), [attendanceList, departmentFilter, employeeMeta, positionFilter, roleFilter]);

  const showEmployeeColumn = canViewOthers || scope === 'all' || !!employeeFilter;
  const checkedIn = !!todayAttendance?.check_in_at;
  const checkedOut = !!todayAttendance?.check_out_at;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4 rounded-xl border border-border bg-card p-6">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-success"><ClockIcon className="size-4" /></span>
          <div className="min-w-0">
            <p className="text-13 text-muted-foreground">{tr('Hôm nay')}</p>
            <p className="text-sm text-foreground">
              {checkedIn
                ? <>{trx('Check-in: <0>{{v1}}</0>', { 0: <span className="font-medium text-success" />, v1: new Date(todayAttendance!.check_in_at!).toLocaleTimeString() })}</>
                : <span className="text-muted-foreground">{tr('Chưa check-in')}</span>}
              <span className="px-2 text-subtle-foreground">·</span>
              {checkedOut
                ? <>{trx('Check-out: <0>{{v1}}</0>', { 0: <span className="font-medium text-info" />, v1: new Date(todayAttendance!.check_out_at!).toLocaleTimeString() })}</>
                : <span className="text-muted-foreground">{tr('Chưa check-out')}</span>}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" disabled={!checkedIn || checkedOut} onClick={() => checkOut()}>{tr('Check-out')}</Button>
          <Button disabled={checkedIn} onClick={() => checkIn()}>{tr('Check-in')}</Button>
        </div>
      </div>

      <FilterBar count={trx('{{count}} bản ghi phù hợp', { count: filteredAttendanceList.length })}>
        {canViewOthers && (
          <>
            <SegmentedControl
              size="sm"
              aria-label={tr('Phạm vi chấm công')}
              value={scope}
              onValueChange={(next) => { setScope(next); setEmployeeFilter(''); }}
              items={[{ value: 'all', label: tr('Tất cả') }, { value: 'mine', label: tr('Của tôi') }]}
            />
            <Select controlSize="sm" wrapperClassName={FILTER_SELECT} value={employeeFilter} onChange={e => setEmployeeFilter(e.target.value)} aria-label={tr('Nhân sự')}>
              <option value="">{scope === 'all' ? tr('Tất cả nhân sự') : tr('Nhân sự hiện tại')}</option>
              <option value="boss">Boss</option>
              {employeeOptions.map(option => <option key={option.employeeId} value={option.employeeId}>{option.name}</option>)}
            </Select>
          </>
        )}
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
        <Select controlSize="sm" wrapperClassName={FILTER_SELECT} value={dateFilter} onChange={e => setDateFilter(e.target.value as ErpDateFilterPreset)} aria-label={tr('Khoảng ngày')}>
          {ERP_DATE_FILTER_OPTIONS.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
        </Select>
        {dateFilter === 'custom' && (
          <>
            <DateInput type="date" controlSize="sm" wrapperClassName="w-40 max-w-full" aria-label={tr('Từ')} value={customDateRange.from} onChange={e => setCustomDateRange(range => ({ ...range, from: e.target.value }))} />
            <DateInput type="date" controlSize="sm" wrapperClassName="w-40 max-w-full" aria-label={tr('Đến')} value={customDateRange.to} onChange={e => setCustomDateRange(range => ({ ...range, to: e.target.value }))} />
          </>
        )}
      </FilterBar>

      <TableFrame minWidth="36rem">
        <thead className="border-b border-border">
          <tr>
            {showEmployeeColumn && <th className={TH}>{tr('Nhân viên')}</th>}
            <th className={TH}>{tr('Ngày')}</th>
            <th className={TH}>{tr('Vào')}</th>
            <th className={TH}>{tr('Ra')}</th>
            <th className={TH}>{tr('Số giờ')}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {filteredAttendanceList.map(a => {
            const hrs = a.check_in_at && a.check_out_at ? ((a.check_out_at - a.check_in_at) / 3600000).toFixed(1) : '-';
            const meta = employeeMeta.get(a.employee_id);
            return (
              <tr key={a.id} className="text-foreground hover:bg-muted/40">
                {showEmployeeColumn && (
                  <td className={TD}>
                    <PersonCell
                      name={getEmpName(a.employee_id)}
                      caption={`${meta?.departmentName || tr('Chưa gán phòng ban')} · ${meta?.positionName || tr('Chưa gán chức vụ')} · ${getRoleLabel(meta?.role)}`}
                    />
                  </td>
                )}
                <td className={TD}>{a.date}</td>
                <td className={TD}>{a.check_in_at ? new Date(a.check_in_at).toLocaleTimeString() : '-'}</td>
                <td className={TD}>{a.check_out_at ? new Date(a.check_out_at).toLocaleTimeString() : '-'}</td>
                <td className={TD}>{hrs}</td>
              </tr>
            );
          })}
          {filteredAttendanceList.length === 0 && (
            <tr><td colSpan={showEmployeeColumn ? 5 : 4}><EmptyState compact icon={<ClockIcon className="size-6" />} title={tr('Chưa có dữ liệu')} /></td></tr>
          )}
        </tbody>
      </TableFrame>
    </div>
  );
}
