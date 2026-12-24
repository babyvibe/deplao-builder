/**
 * mcpIpc: IPC of the Tools → AI agents (MCP) page (only Boss's renderer calls it). Contract: McpIpcContract in
 * src/shared/mcp/types.ts. Every handler answers { success: true, … } or { success: false, error, code? }.
 *
 * Mirrors apiIpc.ts. On an employee machine every channel refuses with EMPLOYEE_MACHINE, except mcp:status, which reports it.
 * No v1 route reaches the mcp:* channels (an AI agent cannot raise its own permissions through the API).
 *
 * The listener, the renderer events and the approval hooks live in src/services/mcp/mcpRuntime.ts; this file only turns the
 * page's requests into calls on the platform and the services, and validates the settings.
 */
import { app, ipcMain, shell } from 'electron';
import Logger from '../../../src/utils/Logger';
import { tr } from '../../../src/shared/i18n';
import { appVersion } from '../../../src/services/api/runtime';
import { ApiError } from '../../../src/services/api/types';
import { SendApprovalError } from '../../../src/services/mcp/approval/types';
import { withChats } from '../../../src/services/mcp/audit/logChats';
import {
    AutoConfigureError, configureClient, detectClients, isAutoConfigAgent, unconfigureClient,
} from '../../../src/services/mcp/clients/autoConfigure';
import { isAllowedMcpDeeplink } from '../../../src/services/mcp/clients/deeplinks';
import { McpbError, buildMcpb, writeMcpbFile } from '../../../src/services/mcp/clients/mcpbBundle';
import { getMcpSetting, isMcpSettingKey, setMcpSetting } from '../../../src/services/mcp/settings';
import * as mcp from '../../../src/services/mcp/mcpRuntime';
import { configFailureText } from '../../../src/shared/mcp/configTexts';
import {
    MCP_IPC,
    type McpClientDetect, type McpIpcContract, type McpIpcFail, type McpIpcResult, type McpSettingKey, type McpStatus,
} from '../../../src/shared/mcp/types';

type Channel = keyof McpIpcContract;
type Req<C extends Channel> = McpIpcContract[C]['req'];
type Res<C extends Channel> = McpIpcContract[C]['res'];

function fail(error: string, code?: string): McpIpcFail {
    return code ? { success: false, error, code } : { success: false, error };
}

function failFrom(err: any): McpIpcFail {
    if (err instanceof ApiError) return fail(err.message, err.code);
    return fail(err?.message || String(err));
}

function validation(message: string): ApiError {
    return new ApiError(400, 'VALIDATION_ERROR', message);
}

/**
 * One ipcMain.handle with the shared rules: the employee-machine refusal, and any thrown error answered as { success: false }.
 * `reportsRefusal` is for mcp:status, which tells the page why instead of failing.
 */
function handle<C extends Channel>(
    channel: C,
    run: (req: Req<C>) => Res<C> | Promise<Res<C>>,
    opts: { reportsRefusal?: boolean } = {},
): void {
    ipcMain.handle(channel, async (_event, req) => {
        try {
            if (!opts.reportsRefusal) {
                const refusal = mcp.machineRefusal();
                if (refusal) return fail(refusal.message, refusal.code);
            }
            return await run(req as Req<C>);
        } catch (err: any) {
            return failFrom(err);
        }
    });
}

function requireId(value: unknown): string {
    const id = typeof value === 'string' ? value.trim() : '';
    if (!id) throw validation(tr('Thiếu mã kết nối'));
    return id;
}

/** A finite number from the request, or undefined (the audit log applies its own limits). */
function finiteNumber(value: unknown): number | undefined {
    const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
    return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}

// ─── Settings ────────────────────────────────────────────────────────────────

export type SettingCheck = { ok: true; value: string } | { ok: false; error: string; code: string };

/** Whole-number settings and the range the page offers for each. */
export const MCP_INT_SETTING_RANGES: Readonly<Partial<Record<McpSettingKey, { min: number; max: number }>>> = {
    mcp_port: { min: 1024, max: 65535 },
    // Many agent clients give up on a call after 60 s (the MCP SDK default): a longer wait would lose the approval_id.
    mcp_approval_wait_s: { min: 5, max: 55 },
    mcp_approval_expire_min: { min: 1, max: 1440 },
    mcp_log_retention_days: { min: 1, max: 365 },
};

const SWITCH_SETTINGS: readonly McpSettingKey[] = ['mcp_enabled', 'mcp_allow_lan', 'mcp_remote_enabled'];

/** Checks one value and returns the text to store (numbers without leading zeros). Pure: nothing is written. */
export function checkMcpSetting(key: McpSettingKey, raw: unknown): SettingCheck {
    const text = typeof raw === 'string' ? raw.trim() : typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : '';
    const range = MCP_INT_SETTING_RANGES[key];
    if (range) {
        const n = /^\d{1,9}$/.test(text) ? Number(text) : NaN;
        if (!Number.isInteger(n) || n < range.min || n > range.max) {
            return { ok: false, code: 'VALIDATION_ERROR', error: tr('Giá trị phải là số nguyên từ {{min}} đến {{max}}', { min: range.min, max: range.max }) };
        }
        return { ok: true, value: String(n) };
    }
    if (SWITCH_SETTINGS.includes(key)) {
        if (text !== '0' && text !== '1') {
            return { ok: false, code: 'VALIDATION_ERROR', error: tr('Giá trị phải là 0 hoặc 1') };
        }
        // Remote access (OAuth, phase D) is not built yet: the switch stays off.
        if (key === 'mcp_remote_enabled' && text === '1') {
            return { ok: false, code: 'NOT_AVAILABLE', error: tr('Truy cập từ xa chưa có trong phiên bản này') };
        }
        return { ok: true, value: text };
    }
    return { ok: true, value: text };
}

/** The main switch: store it, then open or close the listener. A busy port is not a failure of the call: status.error says why. */
async function applyEnabled(enabled: boolean): Promise<McpIpcResult<{ status: McpStatus }>> {
    setMcpSetting('mcp_enabled', enabled ? '1' : '0');
    const platform = mcp.mcpPlatform();
    // Enabled and not running (an earlier start failed): start() tries again. Already running: it changes nothing.
    const status = enabled ? await platform.start() : await platform.stop();
    mcp.pushStatus(status);
    Logger.log(`[mcpIpc] MCP ${enabled ? 'on' : 'off'}${status.error ? ` (${status.error.code})` : ''}`);
    return { success: true, status };
}

async function applySetting(key: McpSettingKey, value: string): Promise<McpIpcResult<{ status: McpStatus }>> {
    const before = getMcpSetting(key);
    setMcpSetting(key, value);
    const platform = mcp.mcpPlatform();
    let status = platform.status();
    // The address agents have in their config changed: close the listener and open it again (also retries a failed start).
    if ((key === 'mcp_port' || key === 'mcp_allow_lan') && value !== before && status.enabled) {
        status = await platform.restart();
    }
    // A shorter retention applies at once instead of at the next start.
    if (key === 'mcp_log_retention_days' && value !== before) mcp.pruneAuditLog();
    mcp.pushStatus(status);
    return { success: true, status };
}

// ─── Install helpers (Claude Desktop package, install links) ─────────────────

/**
 * Text for a failed save. Never the error's own message: Node puts the full path (the person's folders) in it.
 * The same rule holds for every log line below: a code or a file name, never a path.
 */
function saveFailureText(err: any): string {
    switch (err?.code) {
        case 'EACCES':
        case 'EPERM':
        case 'EROFS':
            return tr('Không ghi được vào thư mục Tải về. Kiểm tra quyền của thư mục đó rồi thử lại.');
        case 'ENOSPC':
            return tr('Ổ đĩa đầy nên chưa lưu được gói. Giải phóng bớt dung lượng rồi thử lại.');
        default:
            return tr('Chưa lưu được gói vào thư mục Tải về. Thử lại nhé.');
    }
}

/** Opens the saved file with the program the system has for it; when none took it, shows it in its folder instead. */
async function openOrReveal(file: string): Promise<boolean> {
    let error = 'failed';
    try {
        error = await shell.openPath(file);
    } catch { /* treated like an error text */ }
    if (!error) return true;
    try {
        shell.showItemInFolder(file);
    } catch { /* the file is saved either way */ }
    return false;
}

/** mcp:clients:saveMcpb: build the Claude Desktop package, save it in Downloads, open it. */
async function saveMcpbPackage(): Promise<McpIpcResult<{ fileName: string; opened: boolean }>> {
    let bundle: Buffer;
    try {
        bundle = buildMcpb(appVersion());
    } catch (err: any) {
        Logger.warn(`[mcpIpc] mcpb not built: ${err?.code || err?.name || 'error'}`);
        if (err instanceof McpbError) {
            return fail(tr('Bản Deplao này chưa có bộ cầu nối cho Claude Desktop. Cài lại Deplao rồi thử lại.'), err.code);
        }
        return fail(tr('Chưa tạo được gói cho Claude Desktop. Thử lại nhé.'), 'BUILD_FAILED');
    }
    let saved: { fileName: string; file: string };
    try {
        saved = writeMcpbFile(app.getPath('downloads'), bundle);
    } catch (err: any) {
        Logger.warn(`[mcpIpc] mcpb not saved: ${err?.code || err?.name || 'error'}`);
        return fail(saveFailureText(err), 'SAVE_FAILED');
    }
    Logger.log(`[mcpIpc] mcpb saved: ${saved.fileName}`);
    return { success: true, fileName: saved.fileName, opened: await openOrReveal(saved.file) };
}

/** Short and printable, so an id that came from the renderer cannot spoil a log line. */
function logSafe(value: unknown): string {
    return String(value ?? '').replace(/[^A-Za-z0-9_.-]/g, '?').slice(0, 32);
}

/** mcp:clients:openLink. The link carries the token: it is never logged, never put in an answer or an error. */
async function openInstallLink(agentId: unknown, link: unknown): Promise<McpIpcResult<{}>> {
    if (typeof agentId !== 'string' || typeof link !== 'string' || !isAllowedMcpDeeplink(agentId, link)) {
        Logger.warn(`[mcpIpc] install link refused (agent ${logSafe(agentId)})`);
        return fail(tr('Chỉ mở được liên kết cài đặt của chính AI agent đã chọn'), 'LINK_NOT_ALLOWED');
    }
    try {
        await shell.openExternal(link);
    } catch {
        // No message: Electron puts the whole link in it.
        Logger.warn(`[mcpIpc] install link not opened (agent ${agentId})`);
        return fail(tr('Chưa mở được ứng dụng. Cài ứng dụng đó trước hoặc làm theo các bước hướng dẫn.'), 'OPEN_FAILED');
    }
    Logger.log(`[mcpIpc] install link opened (agent ${agentId})`);
    return { success: true };
}

// ─── Agent config files (src/services/mcp/clients/autoConfigure.ts) ──────────────────────────────────────────────

/**
 * The text and code of a failed write. Fixed sentences, never the error's own message (Node puts the full path in it) and
 * never the token. The log gets the agent id and the code only.
 */
function configFailure(agentId: unknown, err: unknown, action: 'configure' | 'unconfigure'): McpIpcFail {
    if (err instanceof AutoConfigureError) {
        Logger.warn(`[mcpIpc] config ${action} refused (agent ${logSafe(agentId)}): ${err.code}${err.detail ? ` ${logSafe(err.detail)}` : ''}`);
        return fail(configFailureText(err.code, err.configError, err.detail), err.code);
    }
    const code = (err as { code?: unknown } | null)?.code;
    Logger.warn(`[mcpIpc] config ${action} failed (agent ${logSafe(agentId)}): ${typeof code === 'string' ? logSafe(code) : 'error'}`);
    return fail(configFailureText('WRITE_FAILED', undefined, typeof code === 'string' ? code : undefined), 'WRITE_FAILED');
}

/**
 * mcp:clients:configure. The request is an agent id and the connection's token; the file, the address and the entry are the
 * main process's own business (nothing else in the request is read). The token must belong to a connection that works now.
 */
function configureAgent(agentId: unknown, token: unknown): McpIpcResult<{ client: McpClientDetect }> {
    if (!isAutoConfigAgent(agentId)) return configFailure(agentId, new AutoConfigureError('NOT_SUPPORTED', 'No config writer for this agent'), 'configure');
    // verify() answers null for a malformed, unknown, revoked or expired token (it records no use).
    if (typeof token !== 'string' || !mcp.connectionService().verify(token)) {
        return configFailure(agentId, new AutoConfigureError('INVALID_TOKEN', 'Not an active MCP token'), 'configure');
    }
    const status = mcp.mcpPlatform().status();
    try {
        const client = configureClient(agentId, { url: status.url, token, bridge: status.stdioBridge });
        Logger.log(`[mcpIpc] config entry written (agent ${agentId})`);
        return { success: true, client };
    } catch (err) {
        return configFailure(agentId, err, 'configure');
    }
}

/** mcp:clients:unconfigure: removes only the "deplao" entry. */
function unconfigureAgent(agentId: unknown): McpIpcResult<{ client: McpClientDetect }> {
    if (!isAutoConfigAgent(agentId)) return configFailure(agentId, new AutoConfigureError('NOT_SUPPORTED', 'No config writer for this agent'), 'unconfigure');
    try {
        const client = unconfigureClient(agentId);
        Logger.log(`[mcpIpc] config entry removed (agent ${agentId})`);
        return { success: true, client };
    } catch (err) {
        return configFailure(agentId, err, 'unconfigure');
    }
}

// ─── Registration ────────────────────────────────────────────────────────────

export function registerMcpIpc(): void {
    handle(MCP_IPC.status, () => ({ success: true, status: mcp.currentStatus() }), { reportsRefusal: true });

    handle(MCP_IPC.setEnabled, req => applyEnabled(req?.enabled === true));

    handle(MCP_IPC.setSetting, async req => {
        const key = req?.key;
        if (!isMcpSettingKey(key)) return fail(tr('Không có cài đặt {{key}}', { key: String(key) }), 'VALIDATION_ERROR');
        const checked = checkMcpSetting(key, req.value);
        if (checked.ok === false) return fail(checked.error, checked.code);
        return key === 'mcp_enabled' ? applyEnabled(checked.value === '1') : applySetting(key, checked.value);
    });

    // ─── Connections (one per AI agent) ───

    handle(MCP_IPC.connectionsList, req => ({
        success: true,
        // Expired connections stay in the list (the page marks them); only revoked ones are hidden.
        connections: mcp.connectionService().list({ includeRevoked: req?.includeRevoked === true }),
    }));

    handle(MCP_IPC.connectionsCreate, req => {
        const { connection, token } = mcp.connectionService().create(req || {});
        Logger.log(`[mcpIpc] connection created: ${connection.name} (${connection.id}, agent ${connection.clientId}, send mode ${connection.sendMode})`);
        return { success: true, connection, token };
    });

    handle(MCP_IPC.connectionsUpdate, req => {
        const connection = mcp.connectionService().update(requireId(req?.id), req?.patch || {});
        return { success: true, connection };
    });

    handle(MCP_IPC.connectionsRevoke, req => {
        const id = requireId(req?.id);
        const revoked = mcp.connectionService().revoke(id);
        closeApprovals(() => mcp.approvalService().revokeConnection(id));
        if (!revoked) return fail(tr('Không tìm thấy kết nối hoặc kết nối đã bị thu hồi'), 'NOT_FOUND');
        Logger.log(`[mcpIpc] connection revoked: ${id}`);
        return { success: true };
    });

    handle(MCP_IPC.connectionsRotate, req => {
        const { connection, token } = mcp.connectionService().rotate(requireId(req?.id));
        Logger.log(`[mcpIpc] token rotated: ${connection.id}`);
        return { success: true, connection, token };
    });

    handle(MCP_IPC.connectionsRevokeAll, () => {
        const count = mcp.connectionService().revokeAll();
        closeApprovals(() => mcp.approvalService().revokeAll());
        Logger.warn(`[mcpIpc] revoked ALL MCP connections (${count})`);
        return { success: true, count };
    });

    // ─── Log, agents found on this machine ───

    handle(MCP_IPC.logsList, req => {
        const query = req || {};
        const logs = mcp.auditLog().list({
            connectionId: typeof query.connectionId === 'string' && query.connectionId ? query.connectionId : undefined,
            limit: finiteNumber(query.limit),
            // An absolute moment (epoch ms: now minus N days), not a duration.
            sinceMs: finiteNumber(query.sinceMs),
            sent: query.sent === true,
        });
        return { success: true, logs: withChats(logs) };
    });

    // Agents found on this machine: their folder exists, and their config file already has a "deplao" entry or not.
    handle(MCP_IPC.clientsList, () => ({ success: true, clients: detectClients() }));

    // One-tap install: the Claude Desktop package, and the install links of Cursor / VS Code / LM Studio.
    handle(MCP_IPC.clientsSaveMcpb, () => saveMcpbPackage());
    handle(MCP_IPC.clientsOpenLink, req => openInstallLink(req?.agentId, req?.link));

    // Write / remove the "deplao" entry in an agent's own config file.
    handle(MCP_IPC.clientsConfigure, req => configureAgent(req?.agentId, req?.token));
    handle(MCP_IPC.clientsUnconfigure, req => unconfigureAgent(req?.agentId));

    // ─── Send approvals (phase B) ───

    handle(MCP_IPC.approvalsList, () => ({ success: true, approvals: mcp.approvalService().list() }));

    handle(MCP_IPC.approvalsDecide, async decision => {
        try {
            const result = await mcp.approvalService().decide(decision);
            // 'failed' = the person approved but the send or the run itself failed: `error` says why (English, for the agent).
            return {
                success: true,
                status: result.status,
                ...(result.error ? { error: result.error } : {}),
                ...(result.code ? { code: result.code } : {}),
                ...(result.run ? { run: result.run } : {}),
            };
        } catch (err: any) {
            if (err instanceof SendApprovalError) return fail(err.message, err.code);
            throw err;
        }
    });
}

/** Closing a revoked connection's waiting requests never decides whether the revoke itself worked. */
function closeApprovals(close: () => number): void {
    try {
        const closed = close();
        if (closed > 0) Logger.log(`[mcpIpc] ${closed} waiting send request(s) closed`);
    } catch (err: any) {
        Logger.warn(`[mcpIpc] closing waiting send requests failed: ${err?.message || err}`);
    }
}
