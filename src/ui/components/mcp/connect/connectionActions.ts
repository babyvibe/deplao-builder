/**
 * Actions on an existing connection that ask first: new token, disconnect one, disconnect all.
 * Each one shows the confirm dialog, calls ipc.mcp, tells the person if it failed and returns the result (null / false = nothing happened).
 */
import { showConfirm } from '@/components/common/ConfirmDialog';
import { useAppStore } from '@/store/app/appStore';
import ipc from '@/lib/ipc';
import type { McpConnectionView } from '../../../../shared/mcp/types';
import { tr } from '../../../../shared/i18n';
import { failureText, isMcpFail } from '../mcpResult';

function notify(message: string, type: 'success' | 'error'): void {
  useAppStore.getState().showNotification(message, type);
}

export async function rotateConnectionToken(c: McpConnectionView): Promise<{ connection: McpConnectionView; token: string } | null> {
  const ok = await showConfirm({
    title: tr('Tạo lại token cho "{{name}}"?', { name: c.name }),
    message: tr('Token cũ ngừng dùng được ngay. Bạn phải dán token mới vào AI agent.'),
    confirmText: tr('Tạo lại token'),
    variant: 'warning',
  });
  if (!ok || !ipc.mcp) return null;
  try {
    const res = await ipc.mcp.connectionsRotate(c.id);
    if (isMcpFail(res)) notify(res.error || tr('Chưa tạo lại được token'), 'error');
    else return { connection: res.connection, token: res.token };
  } catch (e) {
    notify(failureText(e, tr('Chưa tạo lại được token')), 'error');
  }
  return null;
}

export async function revokeConnection(c: McpConnectionView): Promise<boolean> {
  const ok = await showConfirm({
    title: tr('Ngắt kết nối "{{name}}"?', { name: c.name }),
    message: tr('AI agent dùng kết nối này bị từ chối ngay. Muốn dùng lại phải tạo kết nối mới. Không thể hoàn tác.'),
    confirmText: tr('Ngắt kết nối'),
    variant: 'danger',
  });
  if (!ok || !ipc.mcp) return false;
  try {
    const res = await ipc.mcp.connectionsRevoke(c.id);
    if (isMcpFail(res)) {
      notify(res.error || tr('Chưa ngắt được kết nối'), 'error');
    } else {
      notify(tr('Đã ngắt kết nối'), 'success');
      return true;
    }
  } catch (e) {
    notify(failureText(e, tr('Chưa ngắt được kết nối')), 'error');
  }
  return false;
}

/** Returns how many connections were cut, or null when nothing happened. */
export async function revokeAllConnections(count: number): Promise<number | null> {
  const ok = await showConfirm({
    title: tr('Ngắt tất cả AI agent?'),
    message: tr('Mọi kết nối ({{count}}) bị ngắt ngay. Muốn dùng lại phải tạo kết nối mới. Không thể hoàn tác.', { count }),
    confirmText: tr('Ngắt tất cả'),
    variant: 'danger',
  });
  if (!ok || !ipc.mcp) return null;
  try {
    const res = await ipc.mcp.connectionsRevokeAll();
    if (isMcpFail(res)) {
      notify(res.error || tr('Chưa ngắt được kết nối'), 'error');
    } else {
      notify(tr('Đã ngắt {{count}} kết nối', { count: res.count }), 'success');
      return res.count;
    }
  } catch (e) {
    notify(failureText(e, tr('Chưa ngắt được kết nối')), 'error');
  }
  return null;
}
