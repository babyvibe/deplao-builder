import React from 'react';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { useAppStore } from '@/store/app/appStore';import { ChartIcon, KeyIcon, RefreshIcon, SmartphoneIcon } from '@/components/common/icons';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';


/**
 * Small banner at the top when in Employee mode.
 * Shows connection status and employee name.
 * In simulation mode (boss previewing as employee), shows an immersive simulation bar.
 */
export default function EmployeeConnectionBanner() {
    const { previewEmployeeId } = useEmployeeStore();

    // Boss/standalone simulation mode - immersive employee simulation bar
    if (previewEmployeeId) {
        const store = useEmployeeStore.getState();
        const previewEmp = store.employees.find((e: any) => e.employee_id === previewEmployeeId);
        const assignedCount = previewEmp?.assigned_accounts?.length || 0;
        const permCount = previewEmp?.permissions?.filter((p: any) => p.can_access)?.length || 0;
        const permModules = previewEmp?.permissions?.filter((p: any) => p.can_access)?.map((p: any) => p.module) || [];

        return (
            <div className="flex items-center gap-3 px-4 py-1.5 text-xs bg-gradient-to-r from-amber-900/40 via-orange-900/30 to-amber-900/40 border-b border-amber-700/50 text-amber-200 flex-shrink-0">
                {/* Pulsing indicator */}
                <span className="relative flex-shrink-0">
                    <span className="w-2 h-2 rounded-full bg-amber-400 inline-block animate-pulse" />
                </span>

                {/* Employee avatar + name */}
                <div className="flex items-center gap-2 flex-shrink-0">
                    {previewEmp?.avatar_url ? (
                        <img src={previewEmp.avatar_url} className="w-5 h-5 rounded-full object-cover" alt="" />
                    ) : (
                        <div className="w-5 h-5 rounded-full bg-amber-700 flex items-center justify-center text-10 text-amber-200 font-bold">
                            {previewEmp?.display_name?.charAt(0)?.toUpperCase() || '?'}
                        </div>
                    )}
                    <span className="font-semibold text-amber-100">{trx('<0/> Đang giả lập: {{v1}}', { 0: <RefreshIcon className="w-4 h-4 inline" />, v1: previewEmp?.display_name || tr('Nhân viên') })}
                    </span>
                </div>

                {/* Stats */}
                <div className="flex items-center gap-3 text-11 text-amber-300/70">
                    <span>{trx('<0/> {{assignedCount}} TK Zalo', { 0: <SmartphoneIcon className="w-4 h-4 inline" />, assignedCount })}</span>
                    <span title={permModules.join(', ')}>{trx('<0/> {{permCount}} modules', { 0: <KeyIcon className="w-4 h-4 inline" />, permCount })}</span>
                    <span>@{previewEmp?.username}</span>
                </div>

                <div className="flex-1" />

                {/* Quick nav to dashboard (as employee would see) */}
                <button
                    onClick={() => useAppStore.getState().setView('dashboard')}
                    className="flex items-center gap-1 text-11 font-medium text-amber-300/80 hover:text-amber-100 px-2 py-0.5 rounded-md hover:bg-amber-800/30 transition-colors press"
                    title={tr('Xem Dashboard với góc nhìn nhân viên')}
                >{trx('<0/> Dashboard NV', { 0: <ChartIcon className="w-4 h-4 inline" /> })}
                </button>

                {/* Exit button */}
                <button
                    onClick={() => useEmployeeStore.getState().setPreviewEmployeeId(null)}
                    className="flex items-center gap-1.5 text-11 font-medium text-amber-300 hover:text-foreground px-2.5 py-1 bg-amber-800/30 rounded-lg hover:bg-amber-700/50 transition-colors border border-amber-700/40 press"
                >
                    <svg width="0.625rem" height="0.625rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                        <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                    </svg>
                    {tr('Thoát giả lập')}
                </button>
            </div>
        );
    }

    return null;
}

