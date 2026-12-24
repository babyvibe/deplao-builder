/**
 * Writing the "deplao" entry into an AI agent's own config file, and taking it out again: the calls behind the
 * "Ghi cấu hình vào <agent>" button and the "Gỡ khỏi <agent>" menu item. Each one calls ipc.mcp and turns the answer into one
 * line for the person. The main process picks the file and builds the entry; the token goes there once and is never kept,
 * logged or put into a message here.
 */
import { showConfirm } from '@/components/common/ConfirmDialog';
import { useAppStore } from '@/store/app/appStore';
import ipc from '@/lib/ipc';
import { getMcpAgentOrOther } from '../../../../shared/mcp/clientCatalog';
import type { McpClientDetect } from '../../../../shared/mcp/types';
import { tr } from '../../../../shared/i18n';
import { notifyClientsChanged } from '../clientsChanged';
import { isMcpFail } from '../mcpResult';

export interface AgentConfigResult {
  ok: boolean;
  /** The reason when `ok` is false (short, no path, no token). */
  message: string;
  /** The agent's new state when `ok`. */
  client?: McpClientDetect;
}

/**
 * Agents with no one-tap install: writing the config is their way in, so the button is the main one. The others (Claude Desktop,
 * Cursor, VS Code, LM Studio) have "Mở … để cài" or the package, and the button is a quiet second way.
 */
const WRITE_IS_PRIMARY: ReadonlySet<string> = new Set(['claude-code', 'windsurf', 'cline', 'gemini-cli', 'antigravity', 'zed', 'codex']);

export function writeConfigIsPrimary(agentId: string): boolean {
  return WRITE_IS_PRIMARY.has(agentId);
}

/**
 * The agent is on this computer and Deplao has a config writer for it: the install guide draws the "Ghi cấu hình vào <agent>"
 * block (the button, or the reason when the file is one Deplao will not touch: `configError`).
 */
export function hasConfigWriter(detect: McpClientDetect | null | undefined): detect is McpClientDetect {
  return !!detect && detect.installed && detect.autoConfig === true;
}

/**
 * What to do after the file changed. Claude Desktop keeps running in the tray, so closing the window is not enough; the ChatGPT
 * app may too. The Codex CLI and Claude Code load their servers when a session starts.
 * `after` = 'remove' when the entry was taken out: the restart applies the change, there is no connection to receive.
 */
export function restartHint(agentId: string, agentName: string, after: 'connect' | 'remove' = 'connect'): string {
  if (after === 'remove') {
    if (agentId === 'claude-desktop') return tr('Thoát hẳn Claude Desktop (cả biểu tượng ở khay hệ thống) rồi mở lại để áp dụng thay đổi.');
    if (agentId === 'codex') return tr('Thoát hẳn app ChatGPT rồi mở lại để áp dụng thay đổi. Dùng Codex CLI thì mở phiên mới.');
    if (agentId === 'claude-code') return tr('Mở phiên Claude Code mới để áp dụng thay đổi.');
    if (agentId === 'antigravity') return tr('Trong Antigravity mở MCP Servers rồi bấm Restart ở deplao (hoặc mở lại app) để áp dụng thay đổi. Dùng agy thì mở phiên mới.');
    return tr('Khởi động lại {{name}} để áp dụng thay đổi.', { name: agentName });
  }
  if (agentId === 'claude-desktop') return tr('Thoát hẳn Claude Desktop (cả biểu tượng ở khay hệ thống) rồi mở lại để nhận kết nối.');
  if (agentId === 'codex') return tr('Thoát hẳn app ChatGPT rồi mở lại để nhận kết nối. Dùng Codex CLI thì mở phiên mới.');
  if (agentId === 'claude-code') return tr('Mở phiên Claude Code mới rồi gõ /mcp để xem deplao đã nối chưa.');
  if (agentId === 'antigravity') return tr('Trong Antigravity mở MCP Servers rồi bấm Restart ở deplao (hoặc mở lại app). Dùng agy thì mở phiên mới.');
  return tr('Khởi động lại {{name}} để nhận kết nối.', { name: agentName });
}

/** The last part of a path written with either kind of slash. */
export function fileNameOf(file: string): string {
  return file.split(/[\\/]/).pop() || file;
}

/** Writes (or replaces) the entry. Never throws; the text of a failure comes from the main process or is a fixed fallback. */
export async function writeAgentConfig(agentId: string, token: string): Promise<AgentConfigResult> {
  const fallback = tr('Chưa ghi được tệp cấu hình. Thử lại nhé.');
  const mcp = ipc.mcp;
  if (!mcp) return { ok: false, message: fallback };
  try {
    const res = await mcp.clientsConfigure(agentId, token);
    if (isMcpFail(res)) return { ok: false, message: res.error || fallback };
    notifyClientsChanged();
    return { ok: true, message: '', client: res.client };
  } catch {
    // No text of the error: nothing that touched the call may carry the token onto the screen.
    return { ok: false, message: fallback };
  }
}

function notify(message: string, type: 'success' | 'error'): void {
  useAppStore.getState().showNotification(message, type);
}

/**
 * "Gỡ khỏi <agent>": asks first, then removes only the "deplao" entry. `configFile` (shown with "~") is named in the question
 * when known. Returns true when the entry is gone (or was not there), false when the person said no or it failed.
 */
export async function removeAgentConfig(agentId: string, configFile?: string | null): Promise<boolean> {
  const name = getMcpAgentOrOther(agentId).name;
  const lines = [
    tr('Deplao xoá mục "deplao" khỏi tệp cấu hình của {{name}}. Các mục khác giữ nguyên, bản cũ được lưu cạnh nó với đuôi .deplao-backup.', { name }),
  ];
  if (configFile) lines.push(tr('Tệp: {{file}}', { file: configFile }));
  lines.push(restartHint(agentId, name, 'remove'));
  lines.push(tr('Kết nối trong Deplao vẫn còn. Muốn thu hồi token thì dùng Ngắt kết nối.'));
  const ok = await showConfirm({
    title: tr('Gỡ Deplao khỏi {{name}}?', { name }),
    message: lines.join('\n\n'),
    confirmText: tr('Gỡ khỏi {{name}}', { name }),
    variant: 'danger',
  });
  if (!ok || !ipc.mcp) return false;
  const fallback = tr('Chưa gỡ được Deplao khỏi {{name}}. Thử lại nhé.', { name });
  try {
    const res = await ipc.mcp.clientsUnconfigure(agentId);
    if (isMcpFail(res)) {
      notify(res.error ? tr('Chưa gỡ được Deplao khỏi {{name}}. {{reason}}', { name, reason: res.error }) : fallback, 'error');
      return false;
    }
    notifyClientsChanged();
    notify(tr('Đã gỡ Deplao khỏi {{name}}', { name }), 'success');
    return true;
  } catch {
    notify(fallback, 'error');
    return false;
  }
}
