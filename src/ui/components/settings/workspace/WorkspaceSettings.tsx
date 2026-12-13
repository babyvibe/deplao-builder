import React, { useState, useEffect, useCallback } from 'react';
import { useShallow } from 'zustand/react/shallow';
import ipc from '@/lib/ipc';
import { useWorkspaceStore, WorkspaceInfo } from '@/store/app/workspaceStore';
import { useAppStore } from '@/store/app/appStore';
import { showConfirm } from '../../common/ConfirmDialog';
import { cn } from '@/lib/cn';
import { EditIcon, LinkIcon, PlusIcon, TrashIcon, UserIcon } from '@/components/common/icons';
import { Badge, Button, Checkbox, ChoiceCard, ChoiceCardGroup, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, DialogTitle, FormField, Input, NumberInput } from '@/components/ui';
import WorkspaceIcon, { WorkspaceIconPicker } from '@/components/common/accounts/WorkspaceIcon';
import { SettingsPage } from '../settingsUi';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';


/**
 * Build a normalized Boss URL from an address input and optional port.
 * - If address is already a full URL (http:// or https://), use as-is (ignore port)
 * - Otherwise prepend http:// and append :port
 */
function buildBossUrl(address: string, port: string): string {
    if (!address) return '';
    if (address.startsWith('http://') || address.startsWith('https://')) {
        return address.replace(/\/+$/, '');
    }
    const p = port || '9900';
    return `http://${address}:${p}`;
}

// ── WorkspaceSettings ─────────────────────────────────────────────────────────

/** Workspace "trên máy này" (local: host or single user) or "kết nối máy chủ" (remote: employee machine). */
export const WORKSPACE_KIND_LABEL = { local: tr('Trên máy này'), remote: tr('Kết nối máy chủ') } as const;

export default function WorkspaceSettings() {
    const { workspaces, activeWorkspaceId, setWorkspaces, setActiveWorkspaceId, connectionStatuses } = useWorkspaceStore(useShallow(s => ({
        workspaces: s.workspaces, activeWorkspaceId: s.activeWorkspaceId, setWorkspaces: s.setWorkspaces,
        setActiveWorkspaceId: s.setActiveWorkspaceId, connectionStatuses: s.connectionStatuses,
    })));
    const showNotification = useAppStore(s => s.showNotification);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [showCreateForm, setShowCreateForm] = useState(false);
    // Bumped on every open so the create dialog starts empty.
    const [createRound, setCreateRound] = useState(0);

    const reload = useCallback(async () => {
        const [listRes, activeRes] = await Promise.all([
            ipc.workspace?.list(),
            ipc.workspace?.getActive(),
        ]);
        if (listRes?.success) setWorkspaces(listRes.workspaces);
        if (activeRes?.success) setActiveWorkspaceId(activeRes.workspace.id);
    }, [setWorkspaces, setActiveWorkspaceId]);

    useEffect(() => { reload(); }, [reload]);

    const handleDelete = async (ws: WorkspaceInfo) => {
        const ok = await showConfirm({
            title: tr('Xóa workspace "{{name}}"?', { name: ws.name }),
            message: ws.type === 'local'
                ? tr('DB và tất cả dữ liệu của workspace này sẽ bị xóa vĩnh viễn.')
                : tr('Kết nối tới boss sẽ bị ngắt và workspace bị xóa.'),
            confirmText: tr('Xóa'),
            variant: 'danger',
        });
        if (!ok) return;
        const res = await ipc.workspace?.delete(ws.id);
        if (res?.success) {
            showNotification(tr('Đã xóa workspace'), 'success');
            // Always reload list; if deleted WS was active, workspace:switched event
            // fired from main process will handle full state reload.
            reload();
        } else {
            showNotification(res?.error || tr('Xóa thất bại'), 'error');
        }
    };

    const handleSwitch = async (id: string) => {
        if (id === activeWorkspaceId) return;
        const res = await ipc.workspace?.switch(id);
        if (!res?.success) showNotification(res?.error || tr('Lỗi chuyển workspace'), 'error');
    };

    return (
        <SettingsPage
            title={tr('Workspace')}
            description={tr('Mỗi workspace có dữ liệu, tài khoản và cài đặt riêng. Tối đa 5.')}
            actions={!showCreateForm && (
                <Button size="sm" onClick={() => { setCreateRound(n => n + 1); setShowCreateForm(true); }} leftIcon={<PlusIcon className="h-4 w-4" />}>{tr('Thêm workspace…')}</Button>
            )}
        >
            {/* Create form */}
            <CreateWorkspaceForm
                key={createRound}
                open={showCreateForm}
                onCreated={() => { setShowCreateForm(false); reload(); }}
                onCancel={() => setShowCreateForm(false)}
            />

            {/* Workspace list */}
            <div className="space-y-2">
                {workspaces.map(ws => (
                    editingId === ws.id ? (
                        <EditWorkspaceForm
                            key={ws.id}
                            workspace={ws}
                            connectionStatus={connectionStatuses[ws.id]}
                            onSaved={() => { setEditingId(null); reload(); }}
                            onCancel={() => setEditingId(null)}
                        />
                    ) : (
                        <WorkspaceCard
                            key={ws.id}
                            workspace={ws}
                            isActive={ws.id === activeWorkspaceId}
                            connectionStatus={connectionStatuses[ws.id]}
                            onSwitch={() => handleSwitch(ws.id)}
                            onEdit={() => setEditingId(ws.id)}
                            onDelete={() => handleDelete(ws)}
                        />
                    )
                ))}
            </div>
        </SettingsPage>
    );
}

// ── Workspace Card ─────────────────────────────────────────────────────────────

function OnlineStatus({ connected, latency }: { connected: boolean; latency?: number }) {
    return (
        <Badge variant={connected ? 'success' : 'default'} dot>
            {connected ? tr('Online{{v1}}', { v1: latency ? ` · ${latency}ms` : '' }) : tr('Offline')}
        </Badge>
    );
}

function WorkspaceCard({ workspace, isActive, connectionStatus, onSwitch, onEdit, onDelete }: {
    workspace: WorkspaceInfo;
    isActive: boolean;
    connectionStatus?: { connected: boolean; latency: number };
    onSwitch: () => void;
    onEdit: () => void;
    onDelete: () => void;
}) {
    const isRemote = workspace.type === 'remote';
    const isConnected = connectionStatus?.connected ?? false;

    return (
        <div className={cn(
            'flex items-start gap-3 rounded-xl border p-4 transition-colors',
            isActive ? 'border-primary/40 bg-selected' : 'border-border/60 bg-card hover:border-input',
        )}>
            <WorkspaceIcon icon={workspace.icon} type={workspace.type} size="lg" className="mt-0.5" />

            <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-foreground">{workspace.name}</span>
                    {isActive && <Badge variant="primary">{tr('Đang dùng')}</Badge>}
                    <Badge>{isRemote ? WORKSPACE_KIND_LABEL.remote : WORKSPACE_KIND_LABEL.local}</Badge>
                    {isRemote && <OnlineStatus connected={isConnected} latency={connectionStatus?.latency} />}
                </div>

                <div className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                    {isRemote && workspace.employeeName && (
                        <p className="flex items-center gap-1">
                            <UserIcon className="h-3.5 w-3.5" /> {workspace.employeeName}
                            {workspace.employeeUsername && <span> (@{workspace.employeeUsername})</span>}
                        </p>
                    )}
                    {isRemote && workspace.bossUrl && (
                        <p className="flex items-center gap-1 truncate"><LinkIcon className="h-3.5 w-3.5 flex-shrink-0" /> {workspace.bossUrl.replace(/^https?:\/\//, '')}</p>
                    )}
                    {!isRemote && workspace.dbPath && (
                        <p className="truncate font-mono" title={workspace.dbPath}>{workspace.dbPath}</p>
                    )}
                </div>
            </div>

            <div className="flex flex-shrink-0 items-center gap-1">
                {!isActive && <Button variant="outline" size="sm" onClick={onSwitch}>{tr('Chuyển sang')}</Button>}
                <Button variant="ghost" size="icon" className="h-8 w-8" onClick={onEdit} aria-label={tr('Sửa')} title={tr('Sửa')}>
                    <EditIcon className="h-4 w-4" />
                </Button>
                {workspace.id !== 'default' && (
                    <Button variant="ghost" size="icon" onClick={onDelete} aria-label={tr('Xoá')} title={tr('Xoá')}
                        className="h-8 w-8 text-muted-foreground hover:bg-destructive/10 hover:text-destructive">
                        <TrashIcon className="h-4 w-4" />
                    </Button>
                )}
            </div>
        </div>
    );
}

// ── Field errors ───────────────────────────────────────────────────────────────

type WorkspaceField = 'name' | 'ip' | 'port' | 'username' | 'password';
type WorkspaceErrors = Partial<Record<WorkspaceField, string>>;
/** Order of the fields on screen: the first one with an error gets the focus. */
const WORKSPACE_FIELDS: WorkspaceField[] = ['name', 'ip', 'port', 'username', 'password'];

/** Missing connection details of an employee workspace (the port is not asked when the address is a full URL). */
function connectionErrors(ip: string, port: string, username: string, password: string): WorkspaceErrors {
    const errors: WorkspaceErrors = {};
    if (!ip.trim()) errors.ip = tr('Nhập địa chỉ máy chủ');
    if (!ip.trim().startsWith('http') && !port.trim()) errors.port = tr('Nhập cổng');
    if (!username.trim()) errors.username = tr('Nhập tên đăng nhập');
    if (!password) errors.password = tr('Nhập mật khẩu');
    return errors;
}

/** Shows the errors and puts the cursor in the first wrong field. Returns true when there was none. */
function applyErrors(found: WorkspaceErrors, setErrors: (errors: WorkspaceErrors) => void, idOf: (field: WorkspaceField) => string): boolean {
    setErrors(found);
    const first = WORKSPACE_FIELDS.find(field => found[field]);
    if (!first) return true;
    document.getElementById(idOf(first))?.focus();
    return false;
}

// ── Create Form ────────────────────────────────────────────────────────────────

function CreateWorkspaceForm({ open, onCreated, onCancel }: { open: boolean; onCreated: () => void; onCancel: () => void }) {
    const showNotification = useAppStore(s => s.showNotification);
    const [name, setName] = useState('');
    const [type, setType] = useState<'local' | 'remote'>('local');
    const [icon, setIcon] = useState('');
    // Remote fields - user-friendly
    const [ip, setIp] = useState('');
    const [port, setPort] = useState('9900');
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [autoConnect, setAutoConnect] = useState(true);
    const [saving, setSaving] = useState(false);
    const [loginStep, setLoginStep] = useState<'idle' | 'logging-in' | 'connecting'>('idle');
    const [errors, setErrors] = useState<WorkspaceErrors>({});
    const fieldId = (field: WorkspaceField) => `ws-new-${field}`;
    const clearError = (field: WorkspaceField) => setErrors(prev => (prev[field] ? { ...prev, [field]: undefined } : prev));

    const handleCreate = async () => {
        if (saving) return;
        // Step 1: every field filled in (errors under the fields, cursor in the first one)
        const found: WorkspaceErrors = {
            ...(name.trim() ? {} : { name: tr('Nhập tên workspace') }),
            ...(type === 'remote' ? connectionErrors(ip, port, username, password) : {}),
        };
        if (!applyErrors(found, setErrors, fieldId)) return;
        setSaving(true);

        try {
            if (type === 'remote') {
                const bossUrl = buildBossUrl(ip.trim(), port.trim());

                // Step 2: Login to boss to get token
                setLoginStep('logging-in');
                const loginRes = await ipc.workspace?.loginRemote(bossUrl, username.trim(), password);
                if (!loginRes?.success) {
                    showNotification(loginRes?.error || tr('Đăng nhập thất bại - kiểm tra lại thông tin'), 'error');
                    setSaving(false);
                    setLoginStep('idle');
                    return;
                }

                // Step 3: Create workspace with token
                setLoginStep('connecting');
                const res = await ipc.workspace?.create({
                    name: name.trim(),
                    type: 'remote',
                    icon: icon.trim() || undefined,
                    bossUrl,
                    token: loginRes.token,
                    employeeId: loginRes.employee?.employee_id,
                    employeeName: loginRes.employee?.display_name || username.trim(),
                    employeeUsername: username.trim(),
                    autoConnect,
                });

                if (res?.success) {
                    // Step 4: Auto-connect immediately
                    if (res.workspace?.id && loginRes.token) {
                        await ipc.workspace?.connectRemote(res.workspace.id, bossUrl, loginRes.token);
                    }
                    showNotification(tr('Workspace "{{name}}" - đã kết nối thành công!', { name }), 'success');
                    onCreated();
                } else {
                    showNotification(res?.error || tr('Tạo workspace thất bại'), 'error');
                }
            } else {
                // Local workspace - simple create
                const res = await ipc.workspace?.create({
                    name: name.trim(),
                    type,
                    icon: icon.trim() || undefined,
                });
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
        setSaving(false);
        setLoginStep('idle');
    };

    // The button keeps its text while working; the current step is written beside it.
    const stepLabel = loginStep === 'logging-in' ? tr('Đang đăng nhập...')
        : loginStep === 'connecting' ? tr('Đang kết nối...')
        : tr('Đang tạo...');

    return (
        <Dialog open={open} onOpenChange={o => { if (!o) onCancel(); }} size="md" dirty={name !== '' || ip !== '' || username !== '' || password !== ''}>
        <DialogHeader>
            <DialogTitle>{tr('Thêm workspace')}</DialogTitle>
            <DialogClose />
        </DialogHeader>
        <DialogBody className="space-y-[1.375rem]">
            <FormField label={tr('Tên workspace')} htmlFor={fieldId('name')} error={errors.name}>
                <Input
                    id={fieldId('name')}
                    autoFocus
                    value={name}
                    onChange={e => { setName(e.target.value); clearError('name'); }}
                    onKeyDown={e => { if (e.key === 'Enter') handleCreate(); }}
                    placeholder={tr('vd: Cá nhân, Công ty ABC')}
                    autoComplete="off"
                />
            </FormField>
            <FormField label={tr('Biểu tượng')}>
                <WorkspaceIconPicker value={icon} type={type} onChange={setIcon} disabled={saving} />
            </FormField>

            <FormField label={tr('Loại workspace')}>
                <ChoiceCardGroup aria-label={tr('Loại workspace')} className="space-y-2.5">
                    <ChoiceCard
                        selected={type === 'local'}
                        onSelect={() => setType('local')}
                        disabled={saving}
                        icon={<WorkspaceIcon type="local" size="md" />}
                        title={WORKSPACE_KIND_LABEL.local}
                        description={tr('Đăng nhập tài khoản chat ngay trên máy này (chủ shop, dùng một mình).')}
                    />
                    <ChoiceCard
                        selected={type === 'remote'}
                        onSelect={() => setType('remote')}
                        disabled={saving}
                        icon={<WorkspaceIcon type="remote" size="md" />}
                        title={WORKSPACE_KIND_LABEL.remote}
                        description={tr('Máy nhân viên: dùng tài khoản do quản lý cấp để vào dữ liệu của máy chủ.')}
                    />
                </ChoiceCardGroup>
            </FormField>

            {/* Connection details: right under the choice that needs them */}
            {type === 'remote' && (
                <div className="space-y-[1.375rem]">
                    <p className="text-13 text-muted-foreground">{tr('Địa chỉ máy chủ và tài khoản nhân viên (quản lý gửi cho bạn)')}</p>
                    <ConnectionFields
                        idOf={fieldId}
                        errors={errors}
                        clearError={clearError}
                        ip={ip} setIp={setIp}
                        port={port} setPort={setPort}
                        username={username} setUsername={setUsername}
                        password={password} setPassword={setPassword}
                        onSubmit={handleCreate}
                    />
                    <Checkbox checked={autoConnect} onCheckedChange={setAutoConnect} label={tr('Tự kết nối khi mở app')} />
                </div>
            )}
        </DialogBody>
        <DialogFooter>
            {saving && <p role="status" className="mr-auto text-13 text-muted-foreground">{stepLabel}</p>}
            <Button variant="secondary" onClick={onCancel} disabled={saving}>{tr('Huỷ')}</Button>
            <Button loading={saving} onClick={handleCreate}>{tr('Tạo workspace')}</Button>
        </DialogFooter>
        </Dialog>
    );
}

// ── Connection fields ──────────────────────────────────────────────────────────

/** Server address + port on one line (two short related fields), then the employee login. */
function ConnectionFields({ idOf, errors, clearError, ip, setIp, port, setPort, username, setUsername, password, setPassword, passwordHint, onSubmit }: {
    idOf: (field: WorkspaceField) => string;
    errors: WorkspaceErrors;
    clearError: (field: WorkspaceField) => void;
    ip: string; setIp: (value: string) => void;
    port: string; setPort: (value: string) => void;
    username: string; setUsername: (value: string) => void;
    password: string; setPassword: (value: string) => void;
    passwordHint?: string;
    /** Enter in the password field. */
    onSubmit: () => void;
}) {
    return (
        <>
            <div className="flex gap-3">
                <FormField className="min-w-0 flex-1" label={tr('Địa chỉ máy chủ')} htmlFor={idOf('ip')} error={errors.ip}>
                    <Input
                        id={idOf('ip')}
                        value={ip}
                        onChange={e => { setIp(e.target.value); clearError('ip'); }}
                        placeholder={tr('192.168.1.100 hoặc https://shop.example.com')}
                        autoComplete="off"
                        spellCheck={false}
                    />
                </FormField>
                {/* A full URL (tunnel) carries its own port */}
                {!ip.trim().startsWith('http') && (
                    <FormField className="w-28 shrink-0" label={tr('Cổng')} htmlFor={idOf('port')} error={errors.port}>
                        <NumberInput
                            id={idOf('port')}
                            group={false}
                            maxDigits={5}
                            value={port}
                            onChange={value => { setPort(value); clearError('port'); }}
                            placeholder="9900"
                        />
                    </FormField>
                )}
            </div>
            <FormField label={tr('Tên đăng nhập')} htmlFor={idOf('username')} error={errors.username}>
                <Input
                    id={idOf('username')}
                    value={username}
                    onChange={e => { setUsername(e.target.value); clearError('username'); }}
                    autoComplete="username"
                    spellCheck={false}
                />
            </FormField>
            <FormField label={tr('Mật khẩu')} htmlFor={idOf('password')} hint={passwordHint} error={errors.password}>
                <Input
                    id={idOf('password')}
                    type="password"
                    value={password}
                    onChange={e => { setPassword(e.target.value); clearError('password'); }}
                    onKeyDown={e => { if (e.key === 'Enter') onSubmit(); }}
                    autoComplete="current-password"
                />
            </FormField>
        </>
    );
}

// ── Edit Form ──────────────────────────────────────────────────────────────────

function EditWorkspaceForm({ workspace, connectionStatus, onSaved, onCancel }: {
    workspace: WorkspaceInfo;
    connectionStatus?: { connected: boolean; latency: number };
    onSaved: () => void;
    onCancel: () => void;
}) {
    const showNotification = useAppStore(s => s.showNotification);
    const [name, setName] = useState(workspace.name);
    const [icon, setIcon] = useState(workspace.icon || '');
    const [autoConnect, setAutoConnect] = useState(workspace.autoConnect ?? true);
    const [saving, setSaving] = useState(false);
    const [connecting, setConnecting] = useState(false);

    // Parse IP + Port from existing bossUrl
    const parseBossUrl = (url: string) => {
        if (!url) return { ip: '', port: '9900' };
        try {
            const parsed = new URL(url);
            // Tunnel URL (https:// or non-standard hostname) - preserve full URL
            if (parsed.protocol === 'https:' || parsed.hostname.includes('.')) {
                // Return the full URL as the "ip" so the user can see and edit it
                // Port field will be hidden when ip is a full URL
                return { ip: url.replace(/\/+$/, ''), port: parsed.port || '9900' };
            }
            return { ip: parsed.hostname, port: parsed.port || '9900' };
        } catch {
            // Try without protocol
            const parts = url.replace(/^https?:\/\//, '').split(':');
            return { ip: parts[0] || '', port: parts[1] || '9900' };
        }
    };
    const parsed = parseBossUrl(workspace.bossUrl || '');
    const [ip, setIp] = useState(parsed.ip);
    const [port, setPort] = useState(parsed.port);
    const [username, setUsername] = useState(workspace.employeeUsername || '');
    const [password, setPassword] = useState('');

    const isRemote = workspace.type === 'remote';
    const isConnected = connectionStatus?.connected ?? false;
    const [errors, setErrors] = useState<WorkspaceErrors>({});
    const fieldId = (field: WorkspaceField) => `ws-edit-${field}-${workspace.id}`;
    const clearError = (field: WorkspaceField) => setErrors(prev => (prev[field] ? { ...prev, [field]: undefined } : prev));

    const handleSave = async () => {
        if (saving) return;
        if (!applyErrors(name.trim() ? {} : { name: tr('Nhập tên workspace') }, setErrors, fieldId)) return;
        setSaving(true);
        try {
            const updates: any = { name: name.trim(), icon: icon.trim() || undefined };
            if (isRemote) {
                updates.bossUrl = ip.trim() ? buildBossUrl(ip.trim(), port.trim()) : workspace.bossUrl;
                updates.employeeUsername = username.trim();
                updates.autoConnect = autoConnect;
            }
            const res = await ipc.workspace?.update(workspace.id, updates);
            if (res?.success) {
                showNotification(tr('Đã lưu'), 'success');
                onSaved();
            } else {
                showNotification(res?.error || tr('Lưu thất bại'), 'error');
            }
        } catch {
            showNotification(tr('Lỗi lưu'), 'error');
        }
        setSaving(false);
    };

    const handleConnect = async () => {
        if (connecting) return;
        if (!applyErrors(connectionErrors(ip, port, username, password), setErrors, fieldId)) return;

        setConnecting(true);
        try {
            const bossUrl = buildBossUrl(ip.trim(), port.trim());

            // Step 1: Login to get fresh token
            const loginRes = await ipc.workspace?.loginRemote(bossUrl, username.trim(), password);
            if (!loginRes?.success || !loginRes.token) {
                showNotification(loginRes?.error || tr('Đăng nhập thất bại'), 'error');
                setConnecting(false);
                return;
            }

            // Step 2: Save the employee info (does NOT include URL/token → workspace:update does not reconnect by itself)
            await ipc.workspace?.update(workspace.id, {
                employeeId: loginRes.employee?.employee_id,
                employeeName: loginRes.employee?.display_name || username.trim(),
                employeeUsername: username.trim(),
            });

            // Step 3: Save BOTH the URL and token to the workspace config, then connect through main (heartbeat + Socket.IO)
            // → main emits employee:credentials → the renderer's REST client uses the new URL/token.
            const res = await ipc.workspace?.connectRemote(workspace.id, bossUrl, loginRes.token);
            if (res?.success) {
                showNotification(tr('Đã kết nối tới boss!'), 'success');
            } else {
                showNotification(res?.error || tr('Kết nối thất bại'), 'error');
            }
        } catch {
            showNotification(tr('Lỗi kết nối'), 'error');
        }
        setConnecting(false);
    };

    const handleDisconnect = async () => {
        try {
            await ipc.workspace?.disconnectRemote(workspace.id);
            showNotification(tr('Đã ngắt kết nối'), 'success');
        } catch {
            showNotification(tr('Lỗi ngắt kết nối'), 'error');
        }
    };

    return (
        <div className="space-y-[1.375rem] rounded-xl border border-primary/40 bg-card p-7">
            <h3 className="text-15 font-semibold text-foreground">{tr('Sửa workspace')}</h3>

            <FormField label={tr('Tên workspace')} htmlFor={fieldId('name')} error={errors.name}>
                <Input
                    id={fieldId('name')}
                    autoFocus
                    value={name}
                    onChange={e => { setName(e.target.value); clearError('name'); }}
                    onKeyDown={e => { if (e.key === 'Enter') handleSave(); if (e.key === 'Escape') onCancel(); }}
                    autoComplete="off"
                />
            </FormField>
            <FormField label={tr('Biểu tượng')}>
                <WorkspaceIconPicker value={icon} type={workspace.type} onChange={setIcon} disabled={saving} />
            </FormField>

            {isRemote && (
                <section aria-labelledby={fieldId('name') + '-conn'} className="space-y-[1.375rem] border-t border-border/60 pt-[1.375rem]">
                    <div className="flex items-center justify-between gap-3">
                        <h4 id={fieldId('name') + '-conn'} className="text-sm font-semibold text-foreground">{tr('Kết nối máy chủ')}</h4>
                        <OnlineStatus connected={isConnected} latency={connectionStatus?.latency} />
                    </div>
                    {workspace.employeeName && (
                        <p className="flex items-center gap-1.5 text-13 text-muted-foreground">
                            {trx('<0/> Đang đăng nhập: {{employeeName}}', { 0: <UserIcon className="size-3.5" />, employeeName: workspace.employeeName })}
                            {workspace.employeeUsername && <span> (@{workspace.employeeUsername})</span>}
                        </p>
                    )}
                    <ConnectionFields
                        idOf={fieldId}
                        errors={errors}
                        clearError={clearError}
                        ip={ip} setIp={setIp}
                        port={port} setPort={setPort}
                        username={username} setUsername={setUsername}
                        password={password} setPassword={setPassword}
                        passwordHint={tr('Nhập để kết nối lại')}
                        onSubmit={handleConnect}
                    />
                    <Checkbox checked={autoConnect} onCheckedChange={setAutoConnect} label={tr('Tự kết nối khi mở app')} />
                    <div>
                        {isConnected ? (
                            <Button variant="outline" onClick={handleDisconnect}
                                className="border-destructive/40 text-destructive hover:bg-destructive/10">
                                {tr('Ngắt kết nối')}
                            </Button>
                        ) : (
                            <Button variant="outline" onClick={handleConnect} loading={connecting} leftIcon={<LinkIcon className="size-4" />}>
                                {tr('Đăng nhập và kết nối')}
                            </Button>
                        )}
                    </div>
                </section>
            )}

            <div className="flex items-center justify-end gap-3">
                <Button variant="secondary" onClick={onCancel} disabled={saving}>{tr('Huỷ')}</Button>
                <Button onClick={handleSave} loading={saving}>{tr('Lưu')}</Button>
            </div>
        </div>
    );
}

