/**
 * Start a Zalo 1-1 voice or video call from the UI (chat header, "Gọi lại" on a call message). Main opens the call window and runs the
 * call. Calls are placed only by this app's own window (never the Public API/plugins); an employee machine runs the window and media
 * locally while signalling goes through Boss, the Boss machine rings incoming calls.
 */
import { useCallback } from 'react';
import ipc from '@/lib/ipc';
import { useAppStore } from '@/store/app/appStore';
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
        case 'calls_disabled': return tr('Quản lý đã tắt gọi cuộc gọi của nhân viên');
        case 'probe_running': return tr('Đang thử gọi, đợi một chút rồi gọi lại');
        case 'bad_peer_id': return tr('Không gọi được người này');
        default: return tr('Không gọi được');
    }
}

/** This window may place Zalo calls (main has the call IPC; employees call through Boss's Zalo session). */
export function useZaloCallAvailable(): boolean {
    return typeof ipc.zaloCall?.start === 'function';
}

export function useStartZaloCall(): (params: StartZaloCallParams) => Promise<void> {
    const showNotification = useAppStore((s) => s.showNotification);
    return useCallback(async (params: StartZaloCallParams) => {
        const result = await ipc.zaloCall?.start(params).catch(() => null);
        if (!result?.success) showNotification(zaloCallErrorText(result?.error), 'error');
    }, [showNotification]);
}
