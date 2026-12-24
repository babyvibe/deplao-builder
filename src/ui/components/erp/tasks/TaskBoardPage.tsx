import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useErpTaskStore } from '@/store/erp/erpTaskStore';
import { useErpEmployeeStore } from '@/store/erp/erpEmployeeStore';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { useErpPermissions } from '@/hooks/erp/useErpContext';
import TaskEditorDrawer from './TaskEditorDrawer';
import TaskQuickAdd from './TaskQuickAdd';
import { ConfirmDialog } from '../shared/ErpDialogs';
import { ERP_DATE_FILTER_OPTIONS, getDefaultCustomRange, resolveErpDateRange, type ErpDateFilterPreset } from '../shared/erpDateFilters';
import { EmployeeAvatar, PriorityBadge, StatusBadge } from '../shared/ErpBadges';
import type { ErpTask, ErpTaskPriority, ErpTaskStatus } from '../../../../models/erp';
import { tr, trc, appLocale } from '../../../../shared/i18n';
import {
  Badge, Button, DateInput, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, DialogTitle, DropdownMenu,
  DropdownMenuItem, DropdownMenuSeparator, EmptyState, FormField, Input, SegmentedControl, Select,
} from '@/components/ui';

// Small inline icons (viewBox + rem size so they follow the root font size).
const Svg = ({ className = 'size-4', children }: { className?: string; children: React.ReactNode }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">{children}</svg>
);
const ClockI = ({ className }: { className?: string }) => <Svg className={className}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></Svg>;
const PlayI = ({ className }: { className?: string }) => <Svg className={className}><circle cx="12" cy="12" r="9" /><path d="M10 8.5l5 3.5-5 3.5z" /></Svg>;
const EyeI = ({ className }: { className?: string }) => <Svg className={className}><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></Svg>;
const CheckI = ({ className }: { className?: string }) => <Svg className={className}><circle cx="12" cy="12" r="9" /><path d="M8 12.5l3 3 5-6" /></Svg>;
const XI = ({ className }: { className?: string }) => <Svg className={className}><circle cx="12" cy="12" r="9" /><path d="M9 9l6 6M15 9l-6 6" /></Svg>;
const PlusI = ({ className }: { className?: string }) => <Svg className={className}><path d="M12 5v14M5 12h14" /></Svg>;
const DotsI = ({ className }: { className?: string }) => <Svg className={className}><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></Svg>;
const CalI = ({ className }: { className?: string }) => <Svg className={className}><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></Svg>;
const BoardI = ({ className }: { className?: string }) => <Svg className={className}><rect x="3" y="4" width="5" height="16" rx="1" /><rect x="10" y="4" width="5" height="10" rx="1" /><rect x="17" y="4" width="4" height="13" rx="1" /></Svg>;
const FilterI = ({ className }: { className?: string }) => <Svg className={className}><path d="M3 5h18l-7 8v6l-4-2v-4z" /></Svg>;

// Column icons carry the only colour; the column surface stays neutral.
const STATUS_COLS: { id: ErpTaskStatus; label: string; icon: React.ReactNode }[] = [
  { id: 'todo',      label: tr('Cần làm'),    icon: <ClockI className="size-4 text-muted-foreground" /> },
  { id: 'doing',     label: tr('Đang làm'),   icon: <PlayI className="size-4 text-info" /> },
  { id: 'review',    label: tr('Xem xét'),    icon: <EyeI className="size-4 text-warning" /> },
  { id: 'done',      label: tr('Hoàn thành'), icon: <CheckI className="size-4 text-success" /> },
  { id: 'cancelled', label: tr('Đã huỷ'),     icon: <XI className="size-4 text-destructive" /> },
];

// Explicit sort_order wins; otherwise newest first (ties by id so the order is stable).
const newestFirst = (a: ErpTask, b: ErpTask) =>
  ((a.sort_order ?? 0) - (b.sort_order ?? 0)) || ((b.created_at ?? 0) - (a.created_at ?? 0)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const COLUMN_LIMIT = 8;
// Edge fade for the board scroller: the side that still has hidden columns.
const FADE_MASK = {
  end: 'linear-gradient(to right, #000 calc(100% - 2rem), transparent)',
  start: 'linear-gradient(to right, transparent, #000 2rem)',
  both: 'linear-gradient(to right, transparent, #000 2rem, #000 calc(100% - 2rem), transparent)',
};

type BoardView = 'board' | 'list' | 'reports';

interface Props {
  initialAction?: 'create';
  onActionConsumed?: () => void;
}

const formatDay = (ts: number, withYear = true) =>
  new Intl.DateTimeFormat(appLocale(), { day: '2-digit', month: '2-digit', ...(withYear ? { year: 'numeric' as const } : {}) }).format(new Date(ts)).replace(/-/g, '/'); // vi gives dd-MM without a year; the app writes dd/MM

export default function TaskBoardPage({ initialAction, onActionConsumed }: Props = {}) {
  const { projects, tasks, loadProjects, loadTasks, createProject, activeProjectId, setActiveProject, updateTaskStatus, deleteTask } = useErpTaskStore();
  const { employees, loadEmployees } = useEmployeeStore();
  const loadProfiles = useErpEmployeeStore(s => s.loadProfiles);
  const perms = useErpPermissions();
  const canSeeReports = perms.role === 'owner' || perms.role === 'admin';

  const [view, setView] = useState<'board' | 'list'>('board');
  const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<ErpTaskStatus | null>(null);
  const [editorState, setEditorState] = useState<{ taskId?: string | null; status?: ErpTaskStatus } | null>(null);
  const [quickAddCol, setQuickAddCol] = useState<ErpTaskStatus | null>(null);
  const [expandedCols, setExpandedCols] = useState<Set<ErpTaskStatus>>(new Set());
  const [newProjectModal, setNewProjectModal] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [newProjectError, setNewProjectError] = useState('');
  const [priorityFilter, setPriorityFilter] = useState<'' | ErpTaskPriority>('');
  const [assigneeFilter, setAssigneeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'' | ErpTaskStatus>('');
  const [dateFilter, setDateFilter] = useState<'' | ErpDateFilterPreset>('');
  const [customDateRange, setCustomDateRange] = useState(() => getDefaultCustomRange());
  const [deleteTarget, setDeleteTarget] = useState<ErpTask | null>(null);
  const [cancelConfirm, setCancelConfirm] = useState<{ task: ErpTask } | null>(null);
  const newProjectInputRef = useRef<HTMLInputElement>(null);
  const boardScrollRef = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState<"none" | "start" | "end" | "both">("none");
  // Which board edge still has hidden columns (same idea as the kit TabsList fade).
  const updateFade = () => {
    const el = boardScrollRef.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    if (max <= 1) { setFade("none"); return; }
    const start = el.scrollLeft > 1;
    const end = el.scrollLeft < max - 1;
    setFade(start && end ? "both" : start ? "start" : end ? "end" : "none");
  };
  useEffect(() => {
    if (view !== "board") return;
    updateFade();
    const el = boardScrollRef.current;
    const observer = typeof ResizeObserver !== "undefined" && el ? new ResizeObserver(updateFade) : null;
    if (observer && el) observer.observe(el);
    return () => observer?.disconnect();
  }, [view]);

  useEffect(() => { loadProjects(); loadEmployees(); loadProfiles(); }, []);

  // Open the create flow once when the page is entered with an action.
  useEffect(() => {
    if (initialAction === 'create') {
      setEditorState({ status: 'todo' });
      onActionConsumed?.();
    }
  }, [initialAction]);

  useEffect(() => {
    const resolvedDateRange = dateFilter ? resolveErpDateRange(dateFilter, customDateRange) : null;
    if (dateFilter === 'custom' && !resolvedDateRange) return;
    const nextFilter = { archived: false } as {
      archived: false;
      projectId?: string;
      assigneeId?: string;
      priority?: ErpTaskPriority;
      dueRange?: [number, number];
    };
    if (activeProjectId) nextFilter.projectId = activeProjectId;
    if (assigneeFilter) nextFilter.assigneeId = assigneeFilter;
    if (priorityFilter) nextFilter.priority = priorityFilter;
    if (resolvedDateRange) nextFilter.dueRange = [resolvedDateRange.from, resolvedDateRange.to];
    loadTasks(nextFilter);
  }, [activeProjectId, assigneeFilter, customDateRange, dateFilter, priorityFilter]);

  // Convert vertical wheel → horizontal scroll for the Kanban lane row.
  // Only when the cursor is outside a scrollable column (which owns vertical wheel).
  const handleBoardWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!boardScrollRef.current) return;
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    const target = e.target as HTMLElement;
    const col = target.closest('[data-erp-col-body]') as HTMLElement | null;
    if (col && col.scrollHeight > col.clientHeight) return;
    boardScrollRef.current.scrollTo({ left: boardScrollRef.current.scrollLeft + e.deltaY });
  };

  const allTasks = useMemo(() => Object.values(tasks), [tasks]);
  const projectName = useMemo(() => {
    const map = new Map<string, string>();
    projects.forEach(p => map.set(p.id, p.name));
    return map;
  }, [projects]);

  const projectTasks = useMemo(() => {
    let list = activeProjectId ? allTasks.filter(t => t.project_id === activeProjectId) : allTasks;
    if (statusFilter) list = list.filter(t => t.status === statusFilter);
    return list;
  }, [allTasks, activeProjectId, statusFilter]);

  const tasksByStatus = (status: ErpTaskStatus) =>
    projectTasks.filter(t => t.status === status).sort(newestFirst);

  const activeFilterCount = [activeProjectId, assigneeFilter, priorityFilter, statusFilter, dateFilter].filter(Boolean).length;
  const clearFilters = () => {
    setActiveProject(null);
    setAssigneeFilter('');
    setPriorityFilter('');
    setStatusFilter('');
    setDateFilter('');
    setCustomDateRange(getDefaultCustomRange());
  };

  const handleDrop = (status: ErpTaskStatus) => {
    if (draggingTaskId) {
      const dragged = allTasks.find(t => t.id === draggingTaskId);
      // Confirm before moving to "cancelled" so users don't drop there by accident.
      if (dragged && status === 'cancelled' && dragged.status !== 'cancelled') {
        setCancelConfirm({ task: dragged });
        setDraggingTaskId(null);
        setDragOverCol(null);
        return;
      }
      updateTaskStatus(draggingTaskId, status);
    }
    setDraggingTaskId(null);
    setDragOverCol(null);
  };

  const changeStatus = (task: ErpTask, status: ErpTaskStatus) => {
    if (status === task.status) return;
    if (status === 'cancelled') { setCancelConfirm({ task }); return; }
    updateTaskStatus(task.id, status);
  };

  const submitNewProject = () => {
    if (!newProjectName.trim()) {
      setNewProjectError(tr('Nhập tên project'));
      newProjectInputRef.current?.focus();
      return;
    }
    createProject({ name: newProjectName.trim() }).then(project => {
      if (project) setActiveProject(project.id);
    });
    setNewProjectModal(false);
  };

  const onViewChange = (next: BoardView) => {
    if (next === 'reports') {
      window.dispatchEvent(new CustomEvent('nav:erp', { detail: { subView: 'reports' } }));
      return;
    }
    setView(next);
  };

  // Card actions menu: open, move to another status, delete.
  const renderCardMenu = (task: ErpTask) => (
    <DropdownMenu
      align="end"
      triggerClassName="shrink-0"
      trigger={
        <Button variant="ghost" size="icon-sm" aria-label={tr('Thao tác')} className="-mr-1.5 -mt-1.5 size-7" onClick={e => e.stopPropagation()}>
          <DotsI className="size-4" />
        </Button>
      }
    >
      <DropdownMenuItem onSelect={() => setEditorState({ taskId: task.id })}>{tr('Mở')}</DropdownMenuItem>
      <DropdownMenuSeparator />
      {STATUS_COLS.filter(c => c.id !== task.status).map(c => (
        <DropdownMenuItem key={c.id} icon={c.icon} onSelect={() => changeStatus(task, c.id)}>
          {tr('Chuyển sang {{status}}', { status: c.label })}
        </DropdownMenuItem>
      ))}
      <DropdownMenuSeparator />
      <DropdownMenuItem destructive onSelect={() => setDeleteTarget(task)}>{tr('Xoá task')}</DropdownMenuItem>
    </DropdownMenu>
  );

  const renderDue = (task: ErpTask, short = false) => {
    if (task.status === 'done' && task.completed_at) {
      return (
        <span className="inline-flex min-w-0 items-center gap-1 whitespace-nowrap text-13 text-success">
          <CheckI className="size-3.5" />{formatDay(task.completed_at, !short)}
        </span>
      );
    }
    if (!task.due_date) return null;
    const overdue = task.due_date < Date.now() && task.status !== 'done' && task.status !== 'cancelled';
    return (
      <span className={`inline-flex min-w-0 items-center gap-1 whitespace-nowrap text-13 ${overdue ? 'text-destructive' : 'text-muted-foreground'}`}>
        <CalI className="size-3.5" />{formatDay(task.due_date, !short)}
      </span>
    );
  };

  const renderCard = (task: ErpTask) => {
    const assignees = task.assignees ?? [];
    return (
      <div
        key={task.id}
        draggable
        onDragStart={() => setDraggingTaskId(task.id)}
        onDragEnd={() => { setDraggingTaskId(null); setDragOverCol(null); }}
        onClick={() => setEditorState({ taskId: task.id })}
        className="cursor-pointer rounded-lg border border-border bg-card p-3 shadow-[0_1px_2px_rgb(0_0_0/0.05)] transition-colors hover:border-border-strong"
      >
        <div className="flex items-start gap-2">
          <p className="line-clamp-2 min-w-0 flex-1 break-words text-sm font-medium leading-snug text-foreground">{task.title}</p>
          {renderCardMenu(task)}
        </div>
        {task.project_id && projectName.get(task.project_id) && (
          <Badge size="sm" className="mt-2 max-w-full"><span className="truncate">{projectName.get(task.project_id)}</span></Badge>
        )}
        {assignees.length > 0 && (
          <div className="mt-2 flex min-w-0 items-center gap-1.5">
            <EmployeeAvatar employeeId={assignees[0]} size={20} showName />
            {assignees.length > 1 && <span className="text-13 text-muted-foreground">+{assignees.length - 1}</span>}
          </div>
        )}
        {task.checklist_total ? (
          <div className="mt-2 flex items-center gap-2">
            <div className="h-1 flex-1 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-success" style={{ width: `${((task.checklist_done || 0) / task.checklist_total) * 100}%` }} />
            </div>
            <span className="text-13 text-muted-foreground">{task.checklist_done || 0}/{task.checklist_total}</span>
          </div>
        ) : null}
        <div className="mt-2 flex flex-nowrap items-center justify-between gap-2">
          {renderDue(task, true) ?? <span />}
          <span className="shrink-0">{task.status === 'done' ? <StatusBadge value="done" /> : <PriorityBadge value={task.priority} />}</span>
        </div>
      </div>
    );
  };

  const renderBoard = () => (
    <div
      ref={boardScrollRef}
      onWheel={handleBoardWheel}
      onScroll={updateFade}
      className="min-h-0 flex-1 overflow-x-auto overflow-y-hidden px-6 pb-3 [scrollbar-width:thin]"
      style={fade === 'none' ? undefined : { maskImage: FADE_MASK[fade], WebkitMaskImage: FADE_MASK[fade] }}
    >
      <div className="flex h-full w-full min-w-[64rem] gap-3">
        {STATUS_COLS.map(col => {
          const colTasks = tasksByStatus(col.id);
          const expanded = expandedCols.has(col.id);
          const shown = expanded ? colTasks : colTasks.slice(0, COLUMN_LIMIT);
          const hidden = colTasks.length - shown.length;
          return (
            <div
              key={col.id}
              className={`flex min-w-48 flex-1 basis-0 flex-col rounded-xl border border-border bg-card/60 ${dragOverCol === col.id ? 'ring-2 ring-ring' : ''}`}
              onDragOver={e => { e.preventDefault(); setDragOverCol(col.id); }}
              onDragLeave={() => setDragOverCol(null)}
              onDrop={() => handleDrop(col.id)}
            >
              <div className="flex items-center gap-2 px-4 py-3">
                {col.icon}
                <span className="text-sm font-semibold text-foreground">{col.label}</span>
                <Badge size="sm">{colTasks.length}</Badge>
              </div>
              <div data-erp-col-body className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 pb-3">
                {shown.map(renderCard)}
                {colTasks.length === 0 && quickAddCol !== col.id && (
                  <EmptyState
                    compact
                    icon={<BoardI className="size-5" />}
                    title={tr('Chưa có task')}
                    description={tr('Kéo task vào đây hoặc thêm task mới')}
                  />
                )}
                {hidden > 0 && (
                  <Button variant="ghost" size="sm" onClick={() => setExpandedCols(prev => new Set(prev).add(col.id))}>
                    {tr('Xem thêm {{count}} task', { count: hidden })}
                  </Button>
                )}
                {quickAddCol === col.id ? (
                  <TaskQuickAdd status={col.id} projectId={activeProjectId ?? undefined} onClose={() => setQuickAddCol(null)} />
                ) : (
                  <Button variant="ghost" size="sm" className="justify-start text-muted-foreground" onClick={() => setQuickAddCol(col.id)}>
                    <PlusI className="size-4" />{tr('Thêm task')}
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );

  const renderList = () => {
    // Newest first by creation time (the due-date order lives in "Của tôi").
    const rows = projectTasks.slice().sort(newestFirst);
    return (
      <div className="flex-1 overflow-auto px-6 pb-6 [scrollbar-width:thin]">
        {rows.length === 0 ? (
          <EmptyState icon={<BoardI className="size-6" />} title={tr('Chưa có task')} description={tr('Thêm task mới hoặc đổi bộ lọc')} />
        ) : (
          <div className="min-w-[44rem] overflow-hidden rounded-xl border border-border bg-card">
            <div className="grid grid-cols-[minmax(0,1fr)_9rem_10rem_8rem_8rem_2.5rem] gap-3 border-b border-border px-4 py-2 text-13 text-muted-foreground">
              <span>{tr('Task')}</span><span>{tr('Dự án')}</span><span>{tr('Người phụ trách')}</span><span>{tr('Hạn')}</span><span>{tr('Trạng thái')}</span><span />
            </div>
            {rows.map(task => (
              <div
                key={task.id}
                onClick={() => setEditorState({ taskId: task.id })}
                className="grid cursor-pointer grid-cols-[minmax(0,1fr)_9rem_10rem_8rem_8rem_2.5rem] items-center gap-3 border-b border-border px-4 py-2.5 last:border-b-0 hover:bg-muted"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-sm text-foreground" title={task.title}>{task.title}</span>
                  <PriorityBadge value={task.priority} />
                </div>
                <span className="truncate text-13 text-muted-foreground">{(task.project_id && projectName.get(task.project_id)) || '-'}</span>
                <div className="min-w-0">{task.assignees?.length ? <EmployeeAvatar employeeId={task.assignees[0]} size={20} showName /> : <span className="text-13 text-muted-foreground">-</span>}</div>
                <div>{renderDue(task) ?? <span className="text-13 text-muted-foreground">-</span>}</div>
                <div><StatusBadge value={task.status} /></div>
                <div className="flex justify-end">{renderCardMenu(task)}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  const viewItems: { value: BoardView; label: string }[] = [
    { value: 'board', label: tr('Kanban') },
    { value: 'list', label: tr('Danh sách') },
    ...(canSeeReports ? [{ value: 'reports' as BoardView, label: tr('Báo cáo') }] : []),
  ];

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Page header */}
      <div className="flex flex-shrink-0 flex-wrap items-center gap-4 px-6 pb-3 pt-5">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-info"><BoardI className="size-5" /></span>
          <div className="min-w-0">
            <h1 className="text-15 font-semibold text-foreground">{trc('tên mục', 'Task')}</h1>
            <p className="text-13 text-muted-foreground">{tr('Quản lý và theo dõi tiến độ công việc')}</p>
          </div>
        </div>
        <div className="ml-auto flex items-center gap-3">
          <SegmentedControl aria-label={tr('Chế độ xem')} size="sm" value={view} onValueChange={onViewChange} items={viewItems} />
          <Button size="sm" onClick={() => setEditorState({ status: 'todo' })}><PlusI className="size-4" />{tr('Tạo task')}</Button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-shrink-0 flex-wrap items-center gap-2 px-6 pb-4">
        <Select controlSize="sm" value={activeProjectId ?? ''} onChange={e => setActiveProject(e.target.value || null)} wrapperClassName="w-44 min-w-0">
          <option value="">{tr('Tất cả dự án')}</option>
          {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
        </Select>
        <Select controlSize="sm" value={assigneeFilter} onChange={e => setAssigneeFilter(e.target.value)} wrapperClassName="w-48 min-w-0">
          <option value="">{tr('Tất cả người phụ trách')}</option>
          <option value="boss">Boss</option>
          {employees.map((employee: any) => <option key={employee.employee_id} value={employee.employee_id}>{employee.display_name}</option>)}
        </Select>
        <Select controlSize="sm" value={priorityFilter} onChange={e => setPriorityFilter(e.target.value as '' | ErpTaskPriority)} wrapperClassName="w-44 min-w-0">
          <option value="">{tr('Tất cả ưu tiên')}</option>
          <option value="low">{tr('Thấp')}</option>
          <option value="normal">{tr('Bình thường')}</option>
          <option value="high">{tr('Cao')}</option>
          <option value="urgent">{tr('Khẩn cấp')}</option>
        </Select>
        <Select controlSize="sm" value={statusFilter} onChange={e => setStatusFilter(e.target.value as '' | ErpTaskStatus)} wrapperClassName="w-44 min-w-0">
          <option value="">{tr('Tất cả trạng thái')}</option>
          {STATUS_COLS.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
        </Select>
        <Select controlSize="sm" value={dateFilter} onChange={e => setDateFilter(e.target.value as '' | ErpDateFilterPreset)} wrapperClassName="w-44 min-w-0">
          <option value="">{tr('Tất cả hạn chót')}</option>
          {ERP_DATE_FILTER_OPTIONS.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
        </Select>
        {dateFilter === 'custom' && (
          <>
            <DateInput type="date" controlSize="sm" wrapperClassName="w-auto" className="w-auto" value={customDateRange.from}
              onChange={e => setCustomDateRange(current => ({ ...current, from: e.target.value }))} />
            <DateInput type="date" controlSize="sm" wrapperClassName="w-auto" className="w-auto" value={customDateRange.to}
              onChange={e => setCustomDateRange(current => ({ ...current, to: e.target.value }))} />
          </>
        )}
        <div className="ml-auto flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={clearFilters} title={tr('Xoá tất cả bộ lọc')}>
            <FilterI className="size-4" />{tr('Bộ lọc')}
            {activeFilterCount > 0 && <Badge size="sm" variant="primary">{activeFilterCount}</Badge>}
          </Button>
          <DropdownMenu
            align="end"
            trigger={<Button variant="outline" size="icon-sm" aria-label={tr('Thêm')}><DotsI className="size-4" /></Button>}
          >
            <DropdownMenuItem
              icon={<PlusI className="size-4" />}
              onSelect={() => { setNewProjectName(''); setNewProjectError(''); setNewProjectModal(true); }}
            >
              {tr('Tạo dự án…')}
            </DropdownMenuItem>
          </DropdownMenu>
        </div>
      </div>

      {view === 'board' ? renderBoard() : renderList()}

      {editorState && (
        <TaskEditorDrawer
          taskId={editorState.taskId ?? null}
          defaultStatus={editorState.status ?? 'todo'}
          projectId={activeProjectId ?? undefined}
          onClose={() => setEditorState(null)}
          onSaved={() => undefined}
        />
      )}

      {deleteTarget && (
        <ConfirmDialog
          message={tr('Xoá task "{{title}}"? Hành động không thể hoàn tác.', { title: deleteTarget.title })}
          onConfirm={async () => { await deleteTask(deleteTarget.id); setDeleteTarget(null); }}
          onCancel={() => setDeleteTarget(null)}
        />
      )}

      {cancelConfirm && (
        <ConfirmDialog
          message={tr('Chuyển task "{{title}}" sang cột "Đã huỷ"?', { title: cancelConfirm.task.title })}
          confirmLabel={tr('Huỷ task')}
          danger
          onConfirm={() => { updateTaskStatus(cancelConfirm.task.id, 'cancelled'); setCancelConfirm(null); }}
          onCancel={() => setCancelConfirm(null)}
        />
      )}

      {/* New project dialog */}
      <Dialog
        open={newProjectModal}
        onOpenChange={open => { if (!open) setNewProjectModal(false); }}
        size="sm"
        dirty={!!newProjectName.trim()}
      >
        <DialogHeader>
          <DialogTitle>{tr('Tạo project mới')}</DialogTitle>
          <DialogClose />
        </DialogHeader>
        <DialogBody>
          <FormField label={tr('Tên project')} htmlFor="erp-project-name" error={newProjectError || undefined}>
            <Input
              id="erp-project-name"
              ref={newProjectInputRef}
              autoFocus
              value={newProjectName}
              invalid={!!newProjectError}
              onChange={e => setNewProjectName(e.target.value)}
              onBlur={() => { if (newProjectName) setNewProjectError(newProjectName.trim() ? '' : tr('Nhập tên project')); }}
              onKeyDown={e => { if (e.key === 'Enter') submitNewProject(); }}
              placeholder={tr('Tên project...')}
            />
          </FormField>
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={() => setNewProjectModal(false)}>{tr('Huỷ')}</Button>
          <Button onClick={submitNewProject}>{tr('Tạo')}</Button>
        </DialogFooter>
      </Dialog>
    </div>
  );
}
