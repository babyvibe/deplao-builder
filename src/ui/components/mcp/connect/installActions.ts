/**
 * One-tap installs of the install guide: open the agent with its install link (Cursor, VS Code, LM Studio) and save the
 * package for Claude Desktop. Each one calls ipc.mcp and turns the answer into the one line the panel prints.
 * The install link carries the token: nothing here logs it or puts it in a message.
 */
import ipc from '@/lib/ipc';
import type { McpAgent, McpInstallContext } from '../../../../shared/mcp/clientCatalog';
import { tr } from '../../../../shared/i18n';
import { failureText, isMcpFail } from '../mcpResult';

export interface InstallActionResult {
  ok: boolean;
  /** One line for the person. Empty when there is nothing to add to the hint that is already on screen. */
  message: string;
}

/** The install link to offer, or null: the agent has none, or the token is not known (the link would carry a placeholder). */
export function installLinkFor(agent: McpAgent, ctx: McpInstallContext): string | null {
  if (!ctx.token || typeof agent.deeplink !== 'function') return null;
  return agent.deeplink(ctx) || null;
}

/** Opens `agent` with its install link. ok = the system accepted the link (the app may still need a moment to show up). */
export async function openInstallLink(agent: McpAgent, ctx: McpInstallContext): Promise<InstallActionResult> {
  const failed: InstallActionResult = { ok: false, message: tr('Chưa mở được {{name}}. Làm theo các bước bên dưới.', { name: agent.name }) };
  const link = installLinkFor(agent, ctx);
  const mcp = ipc.mcp;
  if (!link || !mcp) return failed;
  try {
    const res = await mcp.clientsOpenLink(agent.id, link);
    return isMcpFail(res) ? failed : { ok: true, message: '' };
  } catch {
    // Never show the error: it can carry the link, and the link carries the token.
    return failed;
  }
}

export interface SavePackageResult extends InstallActionResult {
  /** A program took the file (Claude Desktop shows its install screen). false = it was only saved. */
  opened: boolean;
}

/** Saves the Claude Desktop package in Downloads and opens it. The package never holds a token. */
export async function saveClaudeDesktopPackage(): Promise<SavePackageResult> {
  const failed = (message: string): SavePackageResult => ({ ok: false, opened: false, message });
  const fallback = tr('Chưa lưu được gói cho Claude Desktop. Thử lại nhé.');
  const mcp = ipc.mcp;
  if (!mcp) return failed(fallback);
  try {
    const res = await mcp.clientsSaveMcpb();
    if (isMcpFail(res)) return failed(res.error || fallback);
    if (res.opened) {
      return {
        ok: true,
        opened: true,
        message: tr('Claude Desktop đang mở màn hình cài. Dán token ở ô Deplao MCP token rồi bấm Cài.'),
      };
    }
    return {
      ok: true,
      opened: false,
      message: tr('Đã lưu {{file}} vào thư mục Tải về. Cài Claude Desktop rồi mở tệp đó.', { file: res.fileName }),
    };
  } catch (e) {
    return failed(failureText(e, fallback));
  }
}
