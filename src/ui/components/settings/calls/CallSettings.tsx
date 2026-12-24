/**
 * Cài đặt → Cuộc gọi: all Zalo call settings in one page — recording (moved from Hội thoại), incoming ringtone (built-in
 * copyright-free melodies or a custom file), corner notification, and the Boss policy for incoming/outgoing calls of
 * employees. Boss edits; an employee machine reads the Boss's settings (read-only).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ipc from '@/lib/ipc';
import { Button, MultiSelect, Select, Switch, Textarea } from '@/components/ui';
import { PlayIcon, PauseIcon } from '@/components/common/icons';
import { Notice, SettingsPage, SettingsRow, SettingsSection } from '../settingsUi';
import { useAppStore } from '@/store/app/appStore';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { CallTones } from '@/lib/calls/callTones';
import { CallRecordingPolicyDialog } from './CallRecordingPolicyDialog';
import { ZALO_CALL_RINGTONE_PATTERNS, type ZaloCallRingtoneId } from '../../../../shared/zalo/zaloCallRingtones';
import type { ZaloCallEmployeeRingMode, ZaloCallSettings, ZaloCallSettingsPatch } from '../../../../shared/zalo/zaloCallSettings';
import { tr, trc } from '../../../../shared/i18n';

const RINGTONE_NAMES: Record<string, string> = {
    default: tr('Mặc định – Ode to Joy (Beethoven)'),
    morning: tr('Morning Mood – Grieg'),
    breeze: tr('Canon in D – Pachelbel'),
    chime: tr('Minuet in G – Petzold'),
    night: tr('Moonlight Sonata – Beethoven'),
    classic: tr('Turkish March – Mozart'),
    furElise: tr('Für Elise – Beethoven'),
    mountainKing: tr('In the Hall of the Mountain King – Grieg'),
    swanLake: tr('Swan Lake – Tchaikovsky'),
    jingleBells: tr('Jingle Bells – Pierpont'),
    greensleeves: tr('Greensleeves – Truyền thống'),
    custom: tr('Tệp tự chọn…'),
};

interface EmployeeOption {
    employee_id: string;
    display_name?: string;
    username?: string;
    role?: string;
    is_active?: number;
    permissions?: Array<{ module: string; can_access: boolean }>;
    assigned_accounts?: string[];
}

function mergeSettings(prev: ZaloCallSettings, patch: ZaloCallSettingsPatch): ZaloCallSettings {
    return {
        ...prev,
        ...patch,
        recording: patch.recording ? { ...prev.recording, ...patch.recording } : prev.recording,
    };
}

export default function CallSettings() {
    const employeeMode = useEmployeeStore((s) => s.mode === 'employee');
    const notify = useAppStore((s) => s.showNotification);
    const [settings, setSettings] = useState<ZaloCallSettings | null>(null);
    const [customRingtoneUrl, setCustomRingtoneUrl] = useState('');
    const [employees, setEmployees] = useState<EmployeeOption[]>([]);
    const [previewing, setPreviewing] = useState(false);
    const [loadError, setLoadError] = useState('');
    const [noticeDraft, setNoticeDraft] = useState('');
    const [saved, setSaved] = useState(false);
    const [policyOpen, setPolicyOpen] = useState(false);
    const tonesRef = useRef<CallTones | null>(null);
    const saveSeq = useRef(0);
    const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const flashSaved = useCallback(() => {
        setSaved(true);
        if (savedTimer.current) clearTimeout(savedTimer.current);
        savedTimer.current = setTimeout(() => setSaved(false), 2000);
    }, []);

    const reload = useCallback(async () => {
        const seq = ++saveSeq.current;
        try {
            const res = await ipc.zaloCall?.getSettings?.();
            if (seq !== saveSeq.current) return;
            if (res?.success && res.settings) {
                setSettings(res.settings);
                setCustomRingtoneUrl(res.customRingtoneUrl || '');
                setLoadError('');
            } else if (res && !res.success) {
                const message = res.error || tr('Không đọc được cài đặt cuộc gọi');
                setLoadError(message);
                notify(message, 'error');
            }
        } catch (err: any) {
            const message = String(err?.message || err) || tr('Không đọc được cài đặt cuộc gọi');
            setLoadError(message);
            notify(message, 'error');
        }
    }, [notify]);

    useEffect(() => { void reload(); }, [reload]);

    // The notice text is a free text field: edit locally and save when the field loses focus (form-kit settings rule).
    useEffect(() => {
        setNoticeDraft(settings?.recording.noticeText ?? '');
    }, [settings?.recording.noticeText]);

    useEffect(() => {
        if (employeeMode) return;
        let alive = true;
        ipc.employee?.list?.()
            .then((res: any) => { if (alive && res?.success && Array.isArray(res.employees)) setEmployees(res.employees); })
            .catch(() => {});
        return () => { alive = false; };
    }, [employeeMode]);

    useEffect(() => () => {
        tonesRef.current?.close();
        tonesRef.current = null;
        if (savedTimer.current) clearTimeout(savedTimer.current);
    }, []);

    const update = useCallback(async (patch: ZaloCallSettingsPatch) => {
        if (employeeMode) return;
        const seq = ++saveSeq.current;
        setSettings((prev) => (prev ? mergeSettings(prev, patch) : prev));
        try {
            const res = await ipc.zaloCall?.setSettings?.(patch);
            if (seq !== saveSeq.current) return;
            if (res?.success && res.settings) {
                setSettings(res.settings);
                setCustomRingtoneUrl(res.customRingtoneUrl || '');
                flashSaved();
            } else {
                notify(res?.error || tr('Không lưu được cài đặt'), 'error');
                void reload();
            }
        } catch (err: any) {
            if (seq !== saveSeq.current) return;
            notify(String(err?.message || err) || tr('Không lưu được cài đặt'), 'error');
            void reload();
        }
    }, [employeeMode, notify, reload, flashSaved]);

    // Ringtone controls -------------------------------------------------------
    const ringtoneView = useMemo(() => {
        if (!settings) return { id: 'default' };
        if (settings.ringtone === 'custom') {
            return customRingtoneUrl ? { id: 'custom', src: customRingtoneUrl } : { id: 'default' };
        }
        return { id: settings.ringtone };
    }, [settings?.ringtone, customRingtoneUrl]);

    useEffect(() => {
        tonesRef.current?.setRingtone(ringtoneView);
    }, [ringtoneView.id, ringtoneView.src]);

    const togglePreview = () => {
        if (!settings) return;
        if (previewing) {
            tonesRef.current?.play(null);
            setPreviewing(false);
            return;
        }
        const tones = tonesRef.current ?? (tonesRef.current = new CallTones());
        tones.setRingtone(ringtoneView);
        tones.play('ringtone');
        setPreviewing(true);
    };

    const pickRingtone = async () => {
        try {
            const res = await ipc.zaloCall?.pickRingtone?.();
            if (!res || res.canceled) return;
            if (!res.success || !res.path) {
                notify(res.error || tr('Không đọc được tệp nhạc chuông'), 'error');
                return;
            }
            setCustomRingtoneUrl(res.url || '');
            await update({ ringtone: 'custom', customRingtonePath: res.path });
        } catch (err: any) {
            notify(String(err?.message || err) || tr('Không đọc được tệp nhạc chuông'), 'error');
        }
    };

    const changeRingtone = async (id: string) => {
        const ringtone = id as ZaloCallRingtoneId;
        if (ringtone === 'custom') {
            if (settings?.customRingtonePath) await update({ ringtone: 'custom' });
            else await pickRingtone();
            return;
        }
        await update({ ringtone });
    };

    // Employee options --------------------------------------------------------
    const employeeItems = useMemo(() => employees
        .filter((e) => e.is_active === 1 && e.role !== 'boss')
        .map((e) => {
            const hasChat = (e.permissions || []).some((p) => p.module === 'chat' && p.can_access);
            const hasAccount = (e.assigned_accounts || []).length > 0;
            const disabled = !hasChat || !hasAccount;
            return {
                value: String(e.employee_id),
                label: String(e.display_name || e.username || e.employee_id),
                description: e.username ? `@${e.username}` : undefined,
                disabled,
                disabledReason: !hasChat ? tr('Chưa có quyền Tin nhắn') : !hasAccount ? tr('Chưa được phân quyền tài khoản') : undefined,
            };
        }), [employees]);

    if (!settings) {
        return (
            <SettingsPage title={tr('Cuộc gọi')}>
                <div className="text-sm text-muted-foreground">{loadError || tr('Đang tải…')}</div>
            </SettingsPage>
        );
    }

    const customName = settings.customRingtonePath ? settings.customRingtonePath.split(/[\\/]/).pop() || '' : '';
    const eligibleEmployeeItems = employeeItems.filter((e) => !e.disabled);
    const selectedEligibleCount = eligibleEmployeeItems.filter((e) => settings.employeeRingIds.includes(e.value)).length;
    const noEmployeeTarget = !employeeMode && settings.employeeRingMode !== 'none'
        && (settings.employeeRingMode === 'all' ? eligibleEmployeeItems.length === 0 : selectedEligibleCount === 0);
    const noRinger = !settings.ringOnBoss && (settings.employeeRingMode === 'none' || noEmployeeTarget);
    const noSelected = !employeeMode && settings.employeeRingMode === 'selected' && selectedEligibleCount === 0;

    return (
        <SettingsPage
            title={tr('Cuộc gọi')}
            description={tr('Ghi âm, nhạc chuông, thông báo cuộc gọi đến và chính sách gọi cho nhân viên.')}
            actions={saved ? <span className="text-13 text-muted-foreground">{tr('Đã lưu')}</span> : undefined}
        >
            {employeeMode && (
                <Notice tone="info" title={tr('Cài đặt do quản lý điều khiển')}>
                    {tr('Cài đặt cuộc gọi đang lấy từ máy Boss. Liên hệ quản lý nếu cần thay đổi.')}
                </Notice>
            )}
            <fieldset disabled={employeeMode} className="m-0 min-w-0 space-y-6 border-0 p-0">
                <SettingsSection
                    title={tr('Ghi âm cuộc gọi')}
                    footer={tr('Ghi âm chỉ lưu trên máy giữ kết nối Zalo. Nút Ghi âm trong cửa sổ cuộc gọi luôn dùng được, kể cả khi tắt tự động ghi âm.')}
                >
                    <SettingsRow
                        title={tr('Tự động ghi âm cuộc gọi')}
                        description={tr('Tự ghi mọi cuộc gọi Zalo thoại và video (mặc định tắt).')}
                        control={
                            <Switch
                                aria-label={tr('Tự động ghi âm cuộc gọi')}
                                checked={settings.recording.autoRecord}
                                onCheckedChange={(v) => {
                                    if (v && !settings.recordingPolicyAccepted) {
                                        setPolicyOpen(true);
                                        return;
                                    }
                                    void update({ recording: { autoRecord: v } });
                                }}
                            />
                        }
                    />
                    <SettingsRow
                        title={tr('Báo cho khách khi ghi âm')}
                        description={tr('Gửi tin nhắn báo cho người bên kia khi bắt đầu ghi âm (mặc định tắt).')}
                        control={
                            <Switch
                                aria-label={tr('Báo cho khách khi ghi âm')}
                                checked={settings.recording.noticeEnabled}
                                onCheckedChange={(v) => {
                                    const nextText = v && !noticeDraft.trim() ? tr('Cuộc gọi này sẽ được ghi âm.') : noticeDraft;
                                    void update({ recording: { noticeEnabled: v, noticeText: nextText } });
                                }}
                            />
                        }
                    />
                    {settings.recording.noticeEnabled && (
                        <SettingsRow title={tr('Nội dung báo')} description={tr('Tin nhắn gửi cho khách ngay khi bắt đầu ghi âm.')}>
                            <Textarea
                                aria-label={tr('Nội dung báo khi ghi âm')}
                                value={noticeDraft}
                                limit={500}
                                autoResize
                                maxRows={6}
                                onChange={(e) => setNoticeDraft(e.target.value.slice(0, 500))}
                                onBlur={() => {
                                    if (noticeDraft !== settings.recording.noticeText) {
                                        void update({ recording: { noticeText: noticeDraft } });
                                    }
                                }}
                            />
                        </SettingsRow>
                    )}
                </SettingsSection>

                <SettingsSection
                    title={tr('Nhạc chuông cuộc gọi đến')}
                    footer={
                        <>
                            {tr('Các bản nhạc chuông dùng giai điệu của những nhạc phẩm đã hết thời hạn bản quyền (public domain). Deplao tự tổng hợp âm thanh, không dùng bản thu âm của bên thứ ba. Tệp tự chọn được chép vào thư mục dữ liệu của Deplao.')}
                            {' '}
                            {tr('Tệp tự chọn chỉ phát trên máy đã chọn tệp; máy nhân viên dùng nhạc chuông có sẵn.')}
                        </>
                    }
                >
                    <SettingsRow title={tr('Nhạc chuông')}>
                        <div className="flex flex-wrap items-center gap-2">
                            <Select
                                aria-label={tr('Nhạc chuông cuộc gọi đến')}
                                value={settings.ringtone}
                                onChange={(e) => void changeRingtone(e.target.value)}
                                wrapperClassName="w-72"
                            >
                                {ZALO_CALL_RINGTONE_PATTERNS.map((p) => (
                                    <option key={p.id} value={p.id}>{RINGTONE_NAMES[p.id] || p.id}</option>
                                ))}
                                <option value="custom">{RINGTONE_NAMES.custom}</option>
                            </Select>
                            <Button variant="secondary" onClick={togglePreview} type="button">
                                {previewing ? <PauseIcon className="size-4" /> : <PlayIcon className="size-4" />}
                                {previewing ? tr('Dừng nghe thử') : tr('Nghe thử')}
                            </Button>
                        </div>
                    </SettingsRow>
                    {settings.ringtone === 'custom' && (
                        <SettingsRow
                            title={tr('Tệp nhạc chuông')}
                            description={customName || tr('Chưa chọn tệp')}
                        >
                            <Button variant="secondary" onClick={() => void pickRingtone()} type="button">
                                {tr('Chọn tệp khác…')}
                            </Button>
                        </SettingsRow>
                    )}
                </SettingsSection>

                <SettingsSection title={tr('Thông báo cuộc gọi đến')}>
                    <SettingsRow
                        title={tr('Thông báo ở góc màn hình')}
                        description={tr('Cửa sổ nhỏ ở góc màn hình có sẵn nút Nghe và Từ chối như Zalo. Tắt để dùng cửa sổ cuộc gọi đầy đủ.')}
                        control={
                            <Switch
                                aria-label={tr('Thông báo ở góc màn hình')}
                                checked={settings.cornerNotify}
                                onCheckedChange={(v) => void update({ cornerNotify: v })}
                            />
                        }
                    />
                </SettingsSection>

                <SettingsSection
                    title={trc('tên mục', 'Cuộc gọi đến')}
                    footer={tr('Nhân viên chỉ nhận cuộc gọi khi được phân quyền tài khoản và có quyền Tin nhắn.')}
                >
                    <SettingsRow
                        title={tr('Đổ chuông trên máy Boss')}
                        description={tr('Tắt để cuộc gọi đến không hiện và không đổ chuông trên máy giữ kết nối Zalo.')}
                        control={
                            <Switch
                                aria-label={tr('Đổ chuông trên máy Boss')}
                                checked={settings.ringOnBoss}
                                onCheckedChange={(v) => void update({ ringOnBoss: v })}
                            />
                        }
                    />
                    <SettingsRow
                        title={tr('Gửi cuộc gọi đến cho nhân viên')}
                        description={tr('Không gửi, gửi tới mọi nhân viên hợp lệ, hoặc chỉ nhân viên được chọn.')}
                        control={
                            <Select
                                aria-label={tr('Gửi cuộc gọi đến cho nhân viên')}
                                value={settings.employeeRingMode}
                                onChange={(e) => void update({ employeeRingMode: e.target.value as ZaloCallEmployeeRingMode })}
                                wrapperClassName="w-56"
                            >
                                <option value="none">{tr('Không gửi')}</option>
                                <option value="all">{tr('Tất cả nhân viên')}</option>
                                <option value="selected">{tr('Chỉ nhân viên được chọn')}</option>
                            </Select>
                        }
                    />
                    {settings.employeeRingMode === 'selected' && !employeeMode && (
                        <SettingsRow
                            title={tr('Nhân viên nhận cuộc gọi')}
                            description={employeeItems.length ? tr('Chọn nhân viên sẽ được đổ chuông khi có cuộc gọi đến.') : tr('Chưa có nhân viên nào có quyền Tin nhắn và được phân quyền tài khoản.')}
                        >
                            <MultiSelect
                                aria-label={tr('Nhân viên nhận cuộc gọi')}
                                items={employeeItems}
                                value={settings.employeeRingIds}
                                onChange={(values) => void update({ employeeRingIds: values })}
                                placeholder={tr('Chọn nhân viên')}
                                allLabel={tr('Tất cả nhân viên')}
                                summary={(n) => tr('Đã chọn {{count}}', { count: n })}
                                popoverClassName="min-w-[18rem]"
                            />
                        </SettingsRow>
                    )}
                    {(noRinger || noSelected || noEmployeeTarget) && (
                        <div className="py-3">
                            <Notice tone="warning">
                                {noRinger
                                    ? tr('Hiện không máy nào đổ chuông cho cuộc gọi đến.')
                                    : noSelected
                                        ? tr('Chưa chọn nhân viên nào nhận cuộc gọi.')
                                        : tr('Chưa có nhân viên nào có quyền Tin nhắn và được phân quyền tài khoản.')}
                            </Notice>
                        </div>
                    )}
                </SettingsSection>

                <SettingsSection title={trc('tên mục', 'Cuộc gọi đi')}>
                    <SettingsRow
                        title={tr('Cho phép nhân viên gọi đi')}
                        description={tr('Nhân viên dùng phiên Zalo của Boss để gọi thoại/video; tắt để chặn nhân viên gọi đi.')}
                        control={
                            <Switch
                                aria-label={tr('Cho phép nhân viên gọi đi')}
                                checked={settings.employeeCanCall}
                                onCheckedChange={(v) => void update({ employeeCanCall: v })}
                            />
                        }
                    />
                </SettingsSection>
            </fieldset>
            <CallRecordingPolicyDialog
                open={policyOpen}
                onCancel={() => setPolicyOpen(false)}
                onAccept={() => {
                    setPolicyOpen(false);
                    void update({ recording: { autoRecord: true }, recordingPolicyAccepted: true });
                }}
            />
        </SettingsPage>
    );
}
