/**
 * IPC of the Ship Nhanh connection: `nhanhship:getState / connectStart / connectReopen / connectCancel / disconnect / refresh`.
 * The shop machine owns the connection; an employee machine asks the shop server for the (already filtered) state.
 */
import { ipcMain } from 'electron';
import WorkspaceManager from '../../../src/utils/app/WorkspaceManager';
import Logger from '../../../src/utils/Logger';
import { proxyToBossWithResult } from '../network/proxyHelper';
import { tr } from '../../../src/shared/i18n';
import NhanhShipService from '../../../src/services/integrations/nhanhship/NhanhShipService';
import type { NhanhShipState } from '../../../src/shared/integrations/nhanhship/types';

function isEmployeeMode(): boolean {
    try {
        return WorkspaceManager.getInstance().getActiveWorkspace()?.type === 'remote';
    } catch {
        return false;
    }
}

function notConnectedState(): NhanhShipState {
    return {
        status: 'not_connected',
        isBossMachine: false,
        pages: [],
        realtime: 'offline',
        connecting: null,
        lastError: null,
        updatedAt: Date.now(),
    };
}

const EMPLOYEE_ONLY_BOSS = () => tr('Chỉ máy chủ shop kết nối được Ship Nhanh');

export function registerNhanhShipIpc(): void {
    const service = () => NhanhShipService.getInstance();

    /** Employee: the connection lives on the shop machine; errors about a missing integration mean "not connected". */
    const employeeState = async (): Promise<{ success: boolean; state: NhanhShipState; error?: string }> => {
        const result = await proxyToBossWithResult('integration:executeByType', {
            type: 'nhanhship', action: 'getConnection', params: {},
        });
        const state = result?.data?.state || result?.state;
        if (result?.success === false && !state) {
            const error = String(result.error || '');
            if (/integration/i.test(error)) return { success: true, state: notConnectedState() };
            return { success: false, error, state: notConnectedState() };
        }
        if (!state) {
            return { success: false, error: tr('Không đọc được trạng thái Ship Nhanh từ máy chủ shop'), state: notConnectedState() };
        }
        return { success: true, state: { ...state, isBossMachine: false } };
    };

    const bossResult = async (run: () => Promise<NhanhShipState> | NhanhShipState) => {
        try {
            const state = await run();
            return { success: true, state };
        } catch (e: any) {
            Logger.error(`[NhanhShipIpc] ${e?.message || e}`);
            return { success: false, error: e?.message || tr('Thao tác Ship Nhanh thất bại'), state: service().getState() };
        }
    };

    ipcMain.handle('nhanhship:getState', async () => {
        if (isEmployeeMode()) return employeeState();
        return bossResult(() => service().getState());
    });

    ipcMain.handle('nhanhship:refresh', async () => {
        if (isEmployeeMode()) return employeeState();
        return bossResult(() => service().refreshConnection());
    });

    ipcMain.handle('nhanhship:connectStart', async () => {
        if (isEmployeeMode()) return { success: false, error: EMPLOYEE_ONLY_BOSS() };
        return bossResult(() => service().connectStart());
    });

    ipcMain.handle('nhanhship:connectReopen', async () => {
        if (isEmployeeMode()) return { success: false, error: EMPLOYEE_ONLY_BOSS() };
        return bossResult(() => service().connectReopen());
    });

    ipcMain.handle('nhanhship:connectCancel', async () => {
        if (isEmployeeMode()) return { success: false, error: EMPLOYEE_ONLY_BOSS() };
        return bossResult(() => service().connectCancel());
    });

    ipcMain.handle('nhanhship:disconnect', async () => {
        if (isEmployeeMode()) return { success: false, error: EMPLOYEE_ONLY_BOSS() };
        return bossResult(() => service().disconnect());
    });
}
