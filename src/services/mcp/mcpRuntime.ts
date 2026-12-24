/**
 * mcpRuntime.ts: the glue between the MCP platform and the running app (docs/mcp/design.md §6.4 and §9, plan A3 / A9 / B2).
 *
 * electron/main.ts calls initMcpRuntime() once at startup and stopMcpRuntime() when the app quits; electron/ipc/mcp/mcpIpc.ts
 * reaches the platform and the services through the accessors below. This file owns
 *   - the renderer events: mcp:statusChanged, mcp:connectionSeen, mcp:approvalRequested, mcp:approvalResolved,
 *   - the hooks of the shared SendApprovalService: a taskbar flash when the main window is not in front, and the number of
 *     waiting requests for the tray tooltip (never an OS notification, never raising the window),
 *   - the start after the app has settled (only while mcp_enabled is on) plus one audit log prune,
 *   - the stop and the audit log flush when the app quits.
 *
 * Costs nothing while MCP is off: McpPlatform, the connection service and the audit log are required on first use, and this file
 * opens no port and arms no timer before the switch is on. What the app provides (window, tray) is injected through
 * McpRuntimeHost, so tests drive everything with fakes.
 *
 * The channel names are written out in the EventBroadcaster.emit calls below on purpose: relaySyncContract.test.ts finds emit
 * sites by scanning for those literals, and every one of them is classified BOSS_ONLY in socket/relayChannels.ts.
 */
import Logger from '../../utils/Logger';
import { tr } from '../../shared/i18n';
import EventBroadcaster from '../event/EventBroadcaster';
import { whenStartupSettled } from '../../utils/startup/startupSettle';
import { MCP_EVENTS, type McpLastClient, type McpServerErrorCode, type McpStatus } from '../../shared/mcp/types';
import { getMcpSettingBool } from './settings';
import { configureSendApprovalService, getSendApprovalService } from './approval/SendApprovalService';
import type { McpPlatform } from './McpPlatform';
import type McpConnectionService from './auth/McpConnectionService';
import type McpAuditLog from './audit/McpAuditLog';

/** What the app (electron/main.ts) provides to the approval hooks. Every call is guarded: a broken window never breaks MCP. */
export interface McpRuntimeHost {
    /** The main window exists and is the window the person is working in. */
    isWindowFocused(): boolean;
    /** Starts the taskbar flash / dock bounce. Never raises the window: focusing it stops the flash. */
    flashWindow(): void;
    /** The number of send requests waiting for the person changed (tray tooltip). */
    pendingApprovalsChanged(count: number): void;
}

export interface McpRuntimeOptions {
    /** Runs `task` once the app has settled. Default: whenStartupSettled (utils/startup/startupSettle). */
    whenSettled?: (task: () => void) => void;
}

/** Why a machine cannot serve MCP (same wording as McpPlatform.start()). */
export interface McpRefusal {
    code: Extract<McpServerErrorCode, 'EMPLOYEE_MACHINE' | 'REMOTE_WORKSPACE'>;
    message: string;
}

function errorText(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}

// ─── Services (required on first use) ────────────────────────────────────────

let platformInUse: McpPlatform | null = null;

/**
 * The one McpPlatform of the app. The renderer events are attached the first time it is asked for (the object is cheap: no port,
 * no timer, the SDK loads on the first request).
 */
export function mcpPlatform(): McpPlatform {
    const platform = (require('./McpPlatform') as typeof import('./McpPlatform')).getMcpPlatform();
    if (platform !== platformInUse) {
        platformInUse = platform;
        platform.setHooks({ onStatus: pushStatus, onConnectionSeen: pushConnectionSeen });
    }
    return platform;
}

export function connectionService(): McpConnectionService {
    return (require('./auth/McpConnectionService').default as typeof import('./auth/McpConnectionService').default).getInstance();
}

export function auditLog(): McpAuditLog {
    return (require('./audit/McpAuditLog').default as typeof import('./audit/McpAuditLog').default).getInstance();
}

export function approvalService(): ReturnType<typeof getSendApprovalService> {
    return getSendApprovalService();
}

// ─── Machine rules ───────────────────────────────────────────────────────────

export function isEmployeeMachine(): boolean {
    try {
        return (require('../api/runtime') as typeof import('../api/runtime')).appMode() === 'employee';
    } catch {
        return false;
    }
}

/** null = this machine can serve MCP. Employee machines and a remote (employee) workspace open in the UI cannot. */
export function machineRefusal(): McpRefusal | null {
    if (isEmployeeMachine()) {
        return { code: 'EMPLOYEE_MACHINE', message: tr('Kết nối AI Agent (MCP) chưa dùng được trên máy nhân viên') };
    }
    try {
        if (!(require('../api/runtime') as typeof import('../api/runtime')).isWorkspaceAvailable()) {
            return { code: 'REMOTE_WORKSPACE', message: tr('Kết nối AI Agent (MCP) chỉ dùng được khi đang mở workspace trên máy này') };
        }
    } catch { /* unknown: let the platform decide */ }
    return null;
}

/** Status for the page: the platform's own (counts and pending approvals included) plus why this machine cannot serve, if so. */
export function currentStatus(): McpStatus {
    const status = mcpPlatform().status();
    const refusal = machineRefusal();
    if (!refusal) return status;
    return {
        ...status,
        // An employee machine never listens; with a remote workspace open the listener of the local one may still be up.
        running: refusal.code === 'EMPLOYEE_MACHINE' ? false : status.running,
        error: { code: refusal.code, message: refusal.message },
    };
}

// ─── Renderer events (BOSS_ONLY, never relayed) ──────────────────────────────

export function pushStatus(status: McpStatus): void {
    try {
        EventBroadcaster.emit('mcp:statusChanged', status);
    } catch (err) {
        Logger.debug(`[MCP] status event failed: ${errorText(err)}`);
    }
}

function pushConnectionSeen(connectionId: string, lastClient: McpLastClient): void {
    try {
        EventBroadcaster.emit('mcp:connectionSeen', { connectionId, lastClient });
    } catch (err) {
        Logger.debug(`[MCP] connectionSeen event failed: ${errorText(err)}`);
    }
}

/** The approval service names the channel; only its two events pass (the literals are what the relay contract test scans for). */
function pushApprovalEvent(channel: string, payload: unknown): void {
    if (channel === MCP_EVENTS.approvalRequested) EventBroadcaster.emit('mcp:approvalRequested', payload);
    else if (channel === MCP_EVENTS.approvalResolved) EventBroadcaster.emit('mcp:approvalResolved', payload);
}

// ─── Approval hooks: taskbar flash + tray count ──────────────────────────────

let host: McpRuntimeHost | null = null;
let lastPending = 0;

/** Called by the approval service whenever the number of requests waiting for the person changes. */
function onPendingApprovalsChanged(count: number): void {
    const rose = count > lastPending;
    lastPending = count;
    const app = host;
    if (!app) return;
    try {
        app.pendingApprovalsChanged(count);
    } catch (err) {
        Logger.debug(`[MCP] tray count failed: ${errorText(err)}`);
    }
    if (!rose) return;
    try {
        // A new request while the person is elsewhere: blink the taskbar button. The card is already in the app.
        if (!app.isWindowFocused()) app.flashWindow();
    } catch (err) {
        Logger.debug(`[MCP] taskbar flash failed: ${errorText(err)}`);
    }
}

// ─── Startup ─────────────────────────────────────────────────────────────────

let startQueued = false;

/**
 * Once at startup (electron/main.ts, after the IPC handlers are registered): hooks the approval service to the renderer and the
 * window, and queues the MCP start for the moment the app has settled. Calling it again only replaces the host.
 */
export function initMcpRuntime(app: McpRuntimeHost, options: McpRuntimeOptions = {}): void {
    host = app;
    configureSendApprovalService({
        emit: pushApprovalEvent, onPendingCountChanged: onPendingApprovalsChanged, onAnsweredLate: done => auditLog().settle(done),
    });
    if (startQueued) return;
    startQueued = true;
    (options.whenSettled || whenStartupSettled)(() => { void startAfterSettle(); });
}

/** Opens the listener when the switch is on, then prunes the audit log once. A failure is in status().error, never thrown. */
async function startAfterSettle(): Promise<void> {
    try {
        // Nothing happens, and no table is created, for people who never turned MCP on.
        if (isEmployeeMachine() || !getMcpSettingBool('mcp_enabled')) return;
        await mcpPlatform().start();
        pruneAuditLog();
    } catch (err) {
        Logger.warn(`[MCP] start after startup failed: ${errorText(err)}`);
    }
}

/** Deletes audit rows older than mcp_log_retention_days. McpAuditLog repeats it hourly after a flush while agents call tools. */
export function pruneAuditLog(): number {
    try {
        const removed = auditLog().prune();
        if (removed > 0) Logger.debug(`[MCP] audit log: ${removed} old row(s) removed`);
        return removed;
    } catch (err) {
        Logger.debug(`[MCP] audit log prune failed: ${errorText(err)}`);
        return 0;
    }
}

// ─── Quit ────────────────────────────────────────────────────────────────────

/**
 * before-quit: writes the audit log and closes the listener. The audit flush is synchronous (it must happen before the database
 * closes, which is the next thing before-quit does); closing the listener is not awaited by the caller. Safe to call twice, and
 * a no-op when MCP was never used in this session.
 */
export function stopMcpRuntime(): Promise<void> {
    const platform = platformInUse;
    if (!platform) return Promise.resolve();
    try {
        // The window is going away: no more renderer events from here on.
        platform.setHooks({ onStatus: undefined, onConnectionSeen: undefined });
    } catch { /* ignore */ }
    try {
        auditLog().flush();
    } catch (err) {
        Logger.debug(`[MCP] audit log flush failed: ${errorText(err)}`);
    }
    return platform.stop().then(
        () => undefined,
        err => { Logger.debug(`[MCP] stop failed: ${errorText(err)}`); },
    );
}

/** Tests: forget the host, the queued start and the platform in use (does not stop a listener). */
export function resetMcpRuntimeForTests(): void {
    host = null;
    lastPending = 0;
    startQueued = false;
    platformInUse = null;
}
