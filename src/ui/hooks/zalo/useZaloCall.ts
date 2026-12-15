/**
 * Start a Zalo 1-1 voice or video call from the UI (chat header, "Gọi lại" on a call message). Main opens the call window and runs the
 * call. Calls are placed only by this app's own window on the machine that holds the Zalo connection: the button is hidden in
 * employee mode, and main refuses the Public API, plugins and employees.
 */
import { useCallback } from 'react';
import ipc from '@/lib/ipc';
import { useAppStore } from '@/store/app/appStore';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { tr } from '../../../shared/i18n';

export interface StartZaloCallParams {
    zaloId: string;
    peerId: string;
    peerName?: string;
    peerAvatar?: string;
    /** A video call (camera on from the start). */
    video?: boolean;
}

export function zaloCallErrorText(error?: string): string {
    switch (error) {
        case 'busy': return tr('Đang có một cuộc gọi khác');
        case 'account_offline': return tr('Tài khoản Zalo đang mất kết nối');
        case 'employee_mode': return tr('Chỉ gọi được trên máy đang giữ kết nối Zalo');
        case 'probe_running': return tr('Đang thử gọi, đợi một chút rồi gọi lại');
        case 'bad_peer_id': return tr('Không gọi được người này');
        default: return tr('Không gọi được');
    }
}

/** This window may place Zalo calls (not in employee mode, and main has the call IPC). */
export function useZaloCallAvailable(): boolean {
    const isEmployee = useEmployeeStore((s) => s.mode === 'employee');
    return !isEmployee && typeof ipc.zaloCall?.start === 'function';
}

export function useStartZaloCall(): (params: StartZaloCallParams) => Promise<void> {
    const showNotification = useAppStore((s) => s.showNotification);
    return useCallback(async (params: StartZaloCallParams) => {
        const result = await ipc.zaloCall?.start(params).catch(() => null);
        if (!result?.success) showNotification(zaloCallErrorText(result?.error), 'error');
    }, [showNotification]);
}
