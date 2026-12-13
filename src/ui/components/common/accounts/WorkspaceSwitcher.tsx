import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useWorkspaceStore, WorkspaceInfo } from '@/store/app/workspaceStore';
import ipc from '@/lib/ipc';
import { useAppStore } from '@/store/app/appStore';
import { useShallow } from 'zustand/react/shallow';
import { Spinner } from '@/components/common/PageLoading';
import { CheckIcon, ChevronDownIcon, HomeIcon, PlusIcon, SettingsIcon, UserIcon } from '@/components/common/icons';
import { cn } from '@/lib/cn';
import WorkspaceIcon from './WorkspaceIcon';
import { tr } from '../../../../shared/i18n';
import { Button, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, DialogTitle, FormField, Input, Select } from '@/components/ui';
import { useOverlayMotion } from '@/components/ui/dialog';


/** Build normalized Boss URL - handles both IP:Port and full tunnel URL */
function buildBossUrl(address: string, port: string): string {
    if (!address) return '';
    if (address.startsWith('http://') || address.startsWith('https://')) {
        return address.replace(/\/+$/, '');
    }
    return `http://${address}:${port || '9900'}`;
}

// ── WorkspaceSwitcher ─────────────────────────────────────────────────────────
// Compact dropdown in TopBar - shows active workspace + quick switch.
// Only visible when multi-workspace mode is active.

export default function WorkspaceSwitcher() {
    const {
        workspaces, activeWorkspaceId, setWorkspaces, setActiveWorkspaceId,
        connectionStatuses, unreadCounts, isSwitching, setIsSwitching,
    } = useWorkspaceStore();
    const { showNotification } = useAppStore(useShallow(s => ({
      showNotification: s.showNotification,
    })));
    const [open, setOpen] = useState(false);
    const [showCreateForm, setShowCreateForm] = useState(false);
    const dropdownRef = useRef<HTMLDivElement>(null);
    const menuMotionRef = useOverlayMotion('popover');

    // ─── Load workspaces on mount ────────────────────────────────────
    const loadWorkspaces = useCallback(async () => {
        try {
            const [listRes, activeRes] = await Promise.all([
                ipc.workspace?.list(),
                ipc.workspace?.getActive(),
            ]);
            if (listRes?.success) setWorkspaces(listRes.workspaces);
            if (activeRes?.success) setActiveWorkspaceId(activeRes.workspace.id);
        } catch { /* */ }
    }, [setWorkspaces, setActiveWorkspaceId]);

    useEffect(() => { loadWorkspaces(); }, [loadWorkspaces]);

    // ─── Listen for workspace:switched events ────────────────────────
    useEffect(() => {
        const unsub = window.electronAPI?.on?.('workspace:switched', (data: any) => {
            if (data?.workspace) {
                setActiveWorkspaceId(data.workspace.id);
                loadWorkspaces();
            }
            setIsSwitching(false);
        });
        return () => { unsub?.(); };
    }, [setActiveWorkspaceId, loadWorkspaces, setIsSwitching]);

    // ─── Click outside to close ──────────────────────────────────────
    useEffect(() => {
        const handler = (e: MouseEvent) => {
            const target = e.target as Element;
            if (dropdownRef.current && !dropdownRef.current.contains(target) && !target.closest?.('[data-ws-create]')) {
                setOpen(false);
                setShowCreateForm(false);
            }
        };
        if (open) document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, [open]);

    // ─── Switch workspace ────────────────────────────────────────────
    const handleSwitch = async (id: string) => {
        if (id === activeWorkspaceId || isSwitching) return;
        setIsSwitching(true);
        setOpen(false);
        // Safety timeout: always reset switching state after 10s
        const safetyTimer = setTimeout(() => setIsSwitching(false), 10000);
        try {
            const res = await ipc.workspace?.switch(id);
            if (!res?.success) {
                showNotification(res?.error || tr('Lỗi chuyển workspace'), 'error');
                clearTimeout(safetyTimer);
                setIsSwitching(false);
            }
            // workspace:switched event will set isSwitching = false
        } catch {
            clearTimeout(safetyTimer);
            setIsSwitching(false);
        }
    };

    // ─── Only show if multi-workspace ────────────────────────────────
    if (workspaces.length <= 1) return null;

    const activeWs = workspaces.find(w => w.id === activeWorkspaceId);

    return (
        <div ref={dropdownRef} className="relative">
            {/* Trigger button */}
            <button
                type="button"
                onClick={() => setOpen(!open)}
                disabled={isSwitching}
                aria-haspopup="menu"
                aria-expanded={open}
                className={cn(
                    'press flex items-center gap-1.5 rounded-lg py-1 pl-1 pr-2 text-xs font-medium transition-[background-color,color,border-color]',
                    isSwitching ? 'cursor-wait bg-muted/50 text-muted-foreground' : 'border border-input/50 bg-card text-foreground hover:bg-muted',
                )}
            >
                {isSwitching ? (
                    <span className="flex size-5 items-center justify-center"><Spinner size={3} /></span>
                ) : (
                    <WorkspaceIcon icon={activeWs?.icon} type={activeWs?.type} size="xs" />
                )}
                <span className="max-w-[6.25rem] truncate">{activeWs?.name || tr('Workspace')}</span>
                <ChevronDownIcon className="size-3 text-muted-foreground" />

                {/* Badge for other workspaces with unread */}
                {(() => {
                    const totalOtherUnread = Object.entries(unreadCounts)
                        .filter(([wsId]) => wsId !== activeWorkspaceId)
                        .reduce((sum, [, count]) => sum + count, 0);
                    if (totalOtherUnread <= 0) return null;
                    return (
                        <span className="absolute -top-1 -right-1 w-4 h-4 bg-red-500 text-9 text-white rounded-full flex items-center justify-center font-bold">
                            {totalOtherUnread > 9 ? '9+' : totalOtherUnread}
                        </span>
                    );
                })()}
            </button>

            {/* Dropdown */}
            {open && (
                <div ref={menuMotionRef} role="menu" className="absolute left-0 top-full z-50 mt-1.5 w-72 origin-top-left rounded-xl border border-border bg-popover p-1.5 text-foreground shadow-lg">
                    {/* Workspace list */}
                    <div className="flex max-h-72 flex-col gap-0.5 overflow-y-auto">
                        {workspaces.map(ws => (
                            <WorkspaceRow
                                key={ws.id}
                                workspace={ws}
                                isActive={ws.id === activeWorkspaceId}
                                connectionStatus={connectionStatuses[ws.id]}
                                unreadCount={unreadCounts[ws.id] || 0}
                                onClick={() => (ws.id === activeWorkspaceId ? setOpen(false) : handleSwitch(ws.id))}
                            />
                        ))}
                    </div>

                    {showCreateForm ? (
                        <CreateWorkspaceDialog
                            onCreated={() => { setShowCreateForm(false); loadWorkspaces(); }}
                            onCancel={() => setShowCreateForm(false)}
                        />
                    ) : null}
                    {/* Footer actions */}
                    <div className="mt-1.5 flex flex-col gap-0.5 border-t border-border pt-1.5">
                        {!showCreateForm && (
                            <>
                                <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => setShowCreateForm(true)}
                                    className={MENU_ACTION_ROW}
                                >
                                    <PlusIcon className="size-4 text-muted-foreground" />
                                    <span>{tr('Thêm workspace…')}</span>
                                </button>
                                <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                        setOpen(false);
                                        window.dispatchEvent(new CustomEvent('nav:view', { detail: { view: 'settings' } }));
                                        setTimeout(() => window.dispatchEvent(new CustomEvent('nav:settings', { detail: { tab: 'workspace' } })), 80);
                                    }}
                                    className={MENU_ACTION_ROW}
                                >
                                    <SettingsIcon className="size-4 text-muted-foreground" />
                                    <span>{tr('Quản lý workspace')}</span>
                                </button>
                            </>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}

// ── Workspace Row ─────────────────────────────────────────────────────────────

/** Footer actions of the menu (add, manage). */
const MENU_ACTION_ROW =
    'press flex min-h-9 w-full items-center gap-3 rounded-lg px-3 py-1.5 text-left text-sm text-foreground transition-[background-color] duration-150 hover:bg-muted focus-visible:bg-muted focus-visible:outline-none';

/** One workspace: glyph tile, name, where it lives (this machine / employee + connection dot); the open one has the check. */
function WorkspaceRow({ workspace, isActive, connectionStatus, unreadCount, onClick }: {
    workspace: WorkspaceInfo;
    isActive: boolean;
    connectionStatus?: { connected: boolean; latency: number };
    unreadCount: number;
    onClick: () => void;
}) {
    const isRemote = workspace.type === 'remote';
    const where = isRemote
        ? (workspace.employeeName ? tr('Nhân viên {{name}}', { name: workspace.employeeName }) : tr('Nhân viên'))
        : tr('Trên máy này');
    return (
        <button
            type="button"
            role="menuitemradio"
            aria-checked={isActive}
            onClick={onClick}
            className={cn(
                'flex min-h-12 w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-[background-color] duration-150 focus-visible:outline-none',
                isActive ? 'bg-selected' : 'hover:bg-muted focus-visible:bg-muted',
            )}
        >
            <WorkspaceIcon icon={workspace.icon} type={workspace.type} size="md" />
            <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium text-foreground">{workspace.name}</span>
                <span className="flex min-w-0 items-center gap-1.5 text-13 text-muted-foreground">
                    {isRemote && connectionStatus ? (
                        <span
                            className={cn('size-1.5 shrink-0 rounded-full', connectionStatus.connected ? 'bg-success' : 'bg-destructive')}
                            title={connectionStatus.connected ? tr('Đã kết nối') : tr('Mất kết nối')}
                        />
                    ) : null}
                    <span className="truncate">{where}</span>
                </span>
            </span>
            {!isActive && unreadCount > 0 ? (
                <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-destructive px-1.5 text-11 font-semibold tabular-nums text-white">
                    {unreadCount > 9 ? '9+' : unreadCount}
                </span>
            ) : null}
            {isActive ? <CheckIcon className="size-4 shrink-0 text-primary" /> : null}
        </button>
    );
}

// ── Create workspace dialog (opened by the add-workspace button) ──

function CreateWorkspaceDialog({ onCreated, onCancel }: { onCreated: () => void; onCancel: () => void }) {
    const { showNotification } = useAppStore(useShallow(s => ({
      showNotification: s.showNotification,
    })));
    const [name, setName] = useState('');
    const [type, setType] = useState<'local' | 'remote'>('local');
    const [ip, setIp] = useState('');
    const [port, setPort] = useState('9900');
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [creating, setCreating] = useState(false);
    const [step, setStep] = useState<'idle' | 'logging-in' | 'connecting'>('idle');
    const [nameError, setNameError] = useState<string | null>(null);

    const handleCreate = async () => {
        if (!name.trim()) {
            setNameError(tr('Nhập tên workspace.'));
            return;
        }
        setCreating(true);
        try {
            if (type === 'remote') {
                if (!ip.trim() || !username.trim() || !password.trim()) {
                    showNotification(tr('Nhập đầy đủ IP, tên đăng nhập và mật khẩu'), 'warning');
                    setCreating(false);
                    return;
                }
                const bossUrl = buildBossUrl(ip.trim(), port.trim() || '9900');

                setStep('logging-in');
                const loginRes = await ipc.workspace?.loginRemote(bossUrl, username.trim(), password);
                if (!loginRes?.success) {
                    showNotification(loginRes?.error || tr('Đăng nhập thất bại'), 'error');
                    setCreating(false);
                    setStep('idle');
                    return;
                }

                setStep('connecting');
                const res = await ipc.workspace?.create({
                    name: name.trim(),
                    type: 'remote',
                    bossUrl,
                    token: loginRes.token,
                    employeeId: loginRes.employee?.employee_id,
                    employeeName: loginRes.employee?.display_name || username.trim(),
                    employeeUsername: username.trim(),
                    autoConnect: true,
                });
                if (res?.success) {
                    if (res.workspace?.id && loginRes.token) {
                        await ipc.workspace?.connectRemote(res.workspace.id, bossUrl, loginRes.token);
                    }
                    showNotification(tr('Workspace "{{name}}" - đã kết nối!', { name }), 'success');
                    onCreated();
                } else {
                    showNotification(res?.error || tr('Tạo thất bại'), 'error');
                }
            } else {
                const res = await ipc.workspace?.create({ name: name.trim(), type });
                if (res?.success) {
                    showNotification(tr('Workspace "{{name}}" đã được tạo', { name }), 'success');
                    onCreated();
                } else {
                    showNotification(res?.error || tr('Tạo thất bại'), 'error');
                }
            }
        } catch {
            showNotification(tr('Lỗi tạo workspace'), 'error');
        }
        setCreating(false);
        setStep('idle');
    };

    return (
        <Dialog
            open
            onOpenChange={(next) => { if (!next) onCancel(); }}
            size="sm"
            dirty={[name, ip, username, password].some((value) => value.trim() !== '')}
            data-ws-create="true"
        >
            <DialogHeader>
                <DialogTitle>{tr('Thêm workspace')}</DialogTitle>
                <DialogClose />
            </DialogHeader>
            <DialogBody>
                <FormField label={tr('Tên workspace')} htmlFor="ws-create-name" error={nameError ?? undefined}>
                    <Input
                        id="ws-create-name"
                        autoFocus
                        value={name}
                        onChange={e => { setName(e.target.value); if (nameError) setNameError(null); }}
                        invalid={!!nameError}
                        placeholder={tr('Tên workspace...')}
                    />
                </FormField>
                <Select
                    value={type}
                    onChange={e => setType(e.target.value as any)}
                >
                    <option value="local"><HomeIcon className="w-4 h-4 inline" /> Local (Boss)</option>
                    <option value="remote"><UserIcon className="w-4 h-4 inline" /> Remote (Nhân viên)</option>
                </Select>
                {type === 'remote' && (
                    <>
                        <div className="flex gap-1.5">
                            <Input
                                value={ip}
                                onChange={e => setIp(e.target.value)}
                                placeholder={tr('IP:Port hoặc https://xxxx.loca.lt')}
                                className="flex-1"
                            />
                            {!ip.startsWith('http') && (
                            <Input
                                value={port}
                                onChange={e => setPort(e.target.value)}
                                placeholder={tr('Port')}
                                className="w-14"
                            />
                            )}
                        </div>
                        <Input
                            value={username}
                            onChange={e => setUsername(e.target.value)}
                            placeholder={tr('Tên đăng nhập')}
                            className="w-full"
                        />
                        <Input
                            value={password}
                            onChange={e => setPassword(e.target.value)}
                            placeholder={tr('Mật khẩu')}
                            type="password"
                            onKeyDown={e => { if (e.key === 'Enter') handleCreate(); }}
                            className="w-full"
                        />
                    </>
                )}
            </DialogBody>
            <DialogFooter>
                <Button variant="secondary" onClick={onCancel}>
                    {tr('Huỷ')}
                </Button>
                <Button loading={creating} onClick={handleCreate}>
                    {tr('Tạo')}
                </Button>
            </DialogFooter>
        </Dialog>
    );
}
