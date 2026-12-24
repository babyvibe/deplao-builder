/**
 * Texts and small formatters of the AI agents (MCP) page: send modes, toolsets, expiry choices, tool names in the log,
 * relative times and the one-line summary of a connection's permissions. Pure functions (no React), so they are easy to test.
 */
import { appLocale, tr, trc } from '../../../shared/i18n';
import type {
  McpCallOutcome,
  McpConnectionView,
  McpErpRole,
  McpSendMode,
  McpToolsetId,
  McpWritePermissions,
} from '../../../shared/mcp/types';

/** A connection counts as "in use" when it made a call in the last 5 minutes (same window as McpStatus.activeConnections). */
export const MCP_ACTIVE_WINDOW_MS = 5 * 60_000;

// ─── Send modes, toolsets, roles ─────────────────────────────────────────────

export interface McpChoice<T extends string> {
  value: T;
  label: string;
  description: string;
}

export function sendModeChoices(): McpChoice<McpSendMode>[] {
  return [
    { value: 'none', label: tr('Chỉ đọc'), description: tr('Đọc tin, tra khách. Không ghi gì.') },
    { value: 'draft', label: tr('Soạn nháp'), description: tr('Đọc và soạn sẵn trả lời vào ô soạn tin. Bạn tự bấm Gửi.') },
    { value: 'ask', label: tr('Hỏi trước khi gửi'), description: tr('AI gửi được, mỗi tin chờ bạn bấm duyệt.') },
    { value: 'direct', label: tr('Gửi ngay'), description: tr('AI gửi luôn, không hỏi. Chưa chắc agent thì chọn Hỏi trước khi gửi.') },
  ];
}

export function sendModeShortLabel(mode: McpSendMode): string {
  switch (mode) {
    case 'none': return tr('Chỉ đọc');
    case 'draft': return tr('Soạn nháp');
    case 'ask': return tr('Hỏi trước khi gửi');
    case 'direct': return tr('Gửi ngay');
  }
}

export function toolsetLabel(id: McpToolsetId): string {
  switch (id) {
    case 'chat': return tr('Chat');
    case 'contacts': return tr('Khách hàng');
    case 'shop': return tr('Bán hàng');
    case 'erp': return tr('Công việc và lịch');
    case 'workflow': return tr('Workflow');
    case 'reports': return tr('Báo cáo');
  }
}

/** Toolset that owns each write switch (a switch counts only while its toolset is on). */
const WRITE_SWITCH_TOOLSET: Record<keyof McpWritePermissions, McpToolsetId> = {
  chat_manage: 'chat',
  contacts: 'contacts',
  campaign_drafts: 'contacts',
  erp: 'erp',
  workflow: 'workflow',
  workflow_drafts: 'workflow',
};

export interface McpWriteSwitch {
  key: keyof McpWritePermissions;
  label: string;
  description: string;
}

/** Keys of the write switches under a toolset, in the order the form lists them (shop and reports have none). */
export function toolsetWriteKeys(id: McpToolsetId): (keyof McpWritePermissions)[] {
  return (Object.keys(WRITE_SWITCH_TOOLSET) as (keyof McpWritePermissions)[]).filter((key) => WRITE_SWITCH_TOOLSET[key] === id);
}

/** Label + one-line explanation of each write switch under a toolset. */
export function toolsetWriteSwitches(id: McpToolsetId): McpWriteSwitch[] {
  return toolsetWriteKeys(id).map((key) => ({ key, ...writeSwitchText(key) }));
}

function writeSwitchText(key: keyof McpWritePermissions): { label: string; description: string } {
  switch (key) {
    case 'chat_manage': return { label: tr('Cho phép sửa hội thoại (đánh dấu đã đọc, gắn nhãn)'), description: '' };
    case 'contacts': return { label: tr('Cho phép ghi'), description: tr('AI thêm được ghi chú vào hồ sơ khách.') };
    case 'campaign_drafts': return { label: tr('Tạo chiến dịch nháp'), description: tr('AI soạn chiến dịch và chọn người nhận. Chiến dịch chỉ gửi khi bạn bấm chạy.') };
    case 'erp': return { label: tr('Cho phép ghi'), description: tr('AI tạo và sửa được công việc, lịch hẹn.') };
    case 'workflow': return { label: tr('Cho phép chạy workflow'), description: tr('Mỗi lần chạy chờ bạn duyệt, trừ khi chế độ gửi là "Gửi ngay".') };
    case 'workflow_drafts': return { label: tr('Tạo workflow mới (tắt sẵn)'), description: tr('AI dựng workflow theo yêu cầu. Workflow chỉ chạy khi bạn bật.') };
  }
}

export function erpRoleLabel(role: McpErpRole): string {
  switch (role) {
    case 'manager': return trc('vai trò ERP', 'Quản lý');
    case 'member': return tr('Thành viên');
    case 'guest': return tr('Khách');
  }
}

/** Expiry choices. `days` null = never. */
export function expiryChoices(): { value: string; days: number | null; label: string }[] {
  return [
    { value: 'never', days: null, label: tr('Không bao giờ') },
    { value: '30', days: 30, label: tr('30 ngày') },
    { value: '90', days: 90, label: tr('90 ngày') },
    { value: '365', days: 365, label: tr('1 năm') },
  ];
}

// ─── Tools in the log ────────────────────────────────────────────────────────

const TOOL_LABELS: Record<string, () => string> = {
  list_accounts: () => tr('Xem tài khoản'),
  list_conversations: () => tr('Xem danh sách hội thoại'),
  get_conversation: () => tr('Đọc hội thoại'),
  search_messages: () => tr('Tìm tin nhắn'),
  get_attachment: () => tr('Xem tệp đính kèm'),
  list_labels: () => tr('Xem nhãn'),
  list_quick_replies: () => tr('Xem tin nhắn nhanh và thư viện'),
  draft_reply: () => tr('Soạn nháp trả lời'),
  send_message: () => tr('Gửi tin nhắn'),
  get_send_status: () => tr('Xem trạng thái gửi'),
  react_to_message: () => tr('Thả cảm xúc'),
  mark_as_read: () => tr('Đánh dấu đã đọc'),
  update_conversation_labels: () => tr('Gắn nhãn hội thoại'),
  search_contacts: () => tr('Tìm khách hàng'),
  get_contact: () => tr('Xem hồ sơ khách'),
  add_contact_note: () => tr('Thêm ghi chú khách'),
  shop_lookup: () => tr('Tra cứu thông tin shop'),
  list_tasks: () => tr('Xem công việc'),
  get_task: () => tr('Xem chi tiết công việc'),
  create_task: () => tr('Tạo công việc'),
  update_task: () => tr('Cập nhật công việc'),
  list_calendar_events: () => tr('Xem lịch'),
  create_calendar_event: () => tr('Tạo lịch hẹn'),
  list_workflows: () => tr('Xem workflow'),
  run_workflow: () => tr('Chạy workflow'),
  get_workflow_run_status: () => tr('Xem trạng thái chạy workflow'),
  get_report: () => tr('Xem báo cáo'),
  list_workflow_node_types: () => tr('Xem các bước workflow'),
  create_workflow: () => tr('Tạo workflow (tắt sẵn)'),
  create_campaign: () => tr('Tạo chiến dịch nháp'),
  add_campaign_recipients: () => tr('Thêm người nhận vào chiến dịch nháp'),
};

/** Name of a tool as the person reads it. Unknown tools (new server version) show the id with spaces. */
export function toolLabel(tool: string): string {
  const known = TOOL_LABELS[tool];
  if (known) return known();
  const text = tool.replace(/[_-]+/g, ' ').trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : tr('Công cụ');
}

export type OutcomeTone = 'ok' | 'error' | 'wait' | 'muted';

/** Short result text of a call. `tookMs` shows next to a plain success only (an approval has no meaningful duration). */
export function outcomeInfo(outcome: McpCallOutcome): { label: string; tone: OutcomeTone; showDuration: boolean } {
  switch (outcome) {
    case 'ok': return { label: tr('Xong'), tone: 'ok', showDuration: true };
    case 'error': return { label: tr('Lỗi'), tone: 'error', showDuration: true };
    case 'pending': return { label: tr('Đang chờ duyệt'), tone: 'wait', showDuration: false };
    case 'approved': return { label: tr('Đã duyệt'), tone: 'ok', showDuration: false };
    case 'declined': return { label: tr('Bị từ chối'), tone: 'error', showDuration: false };
    case 'expired': return { label: tr('Hết hạn duyệt'), tone: 'muted', showDuration: false };
  }
}

// ─── Time ────────────────────────────────────────────────────────────────────

let relativeFormat: { locale: string; rtf: Intl.RelativeTimeFormat } | null = null;

function rtfFor(locale: string): Intl.RelativeTimeFormat {
  if (!relativeFormat || relativeFormat.locale !== locale) {
    relativeFormat = { locale, rtf: new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }) };
  }
  return relativeFormat.rtf;
}

/** "2 phút trước", "hôm qua", "3 ngày trước" (follows the UI language). Under a minute: "vừa xong". */
export function relativeTime(at: number, now: number = Date.now()): string {
  const diffSec = Math.round((at - now) / 1000);
  const abs = Math.abs(diffSec);
  if (abs < 60) return tr('vừa xong');
  const rtf = rtfFor(appLocale());
  if (abs < 3600) return rtf.format(Math.round(diffSec / 60), 'minute');
  if (abs < 86_400) return rtf.format(Math.round(diffSec / 3600), 'hour');
  if (abs < 86_400 * 30) return rtf.format(Math.round(diffSec / 86_400), 'day');
  if (abs < 86_400 * 365) return rtf.format(Math.round(diffSec / (86_400 * 30)), 'month');
  return rtf.format(Math.round(diffSec / (86_400 * 365)), 'year');
}

// ─── Connections ─────────────────────────────────────────────────────────────

export type ConnectionStatusKind = 'never' | 'active' | 'idle' | 'expired';

export function connectionStatus(c: Pick<McpConnectionView, 'lastUsedAt' | 'expiresAt'>, now: number = Date.now()): { kind: ConnectionStatusKind; text: string } {
  if (c.expiresAt != null && c.expiresAt <= now) return { kind: 'expired', text: tr('Đã hết hạn') };
  if (!c.lastUsedAt) return { kind: 'never', text: tr('Chưa kết nối lần nào') };
  const when = relativeTime(c.lastUsedAt, now);
  if (now - c.lastUsedAt < MCP_ACTIVE_WINDOW_MS) return { kind: 'active', text: tr('Đang dùng · {{when}}', { when }) };
  return { kind: 'idle', text: tr('Lần cuối: {{when}}', { when }) };
}

/** "Chat, Khách hàng (có ghi)" */
export function toolsetsSummary(c: Pick<McpConnectionView, 'toolsets' | 'write'>): string {
  if (c.toolsets.length === 0) return tr('Chưa bật nhóm công cụ nào');
  return c.toolsets
    .map((id) => (toolsetWriteKeys(id).some((key) => c.write[key])
      ? tr('{{name}} (có ghi)', { name: toolsetLabel(id) })
      : toolsetLabel(id)))
    .join(', ');
}

/** One line under the connection name: "Soạn nháp · 3 tài khoản · Chat, Khách hàng". */
export function permissionSummary(c: Pick<McpConnectionView, 'toolsets' | 'write' | 'sendMode' | 'accountIds'>): string {
  const parts: string[] = [];
  // The send mode only means something when the Chat toolset is on.
  if (c.toolsets.includes('chat')) parts.push(sendModeShortLabel(c.sendMode));
  if (c.accountIds === null) parts.push(tr('Mọi tài khoản'));
  else if (c.accountIds.length === 0) parts.push(tr('Chưa chọn tài khoản'));
  else parts.push(tr('{{count}} tài khoản', { count: c.accountIds.length }));
  parts.push(toolsetsSummary(c));
  return parts.join(' · ');
}

/** The real agent seen on the last call ("cursor-vscode 1.0.0"), or null when nothing was seen yet. */
export function lastClientText(c: Pick<McpConnectionView, 'lastClient'>): string | null {
  const client = c.lastClient;
  if (!client) return null;
  const name = (client.name || '').trim();
  if (name) return client.version ? `${name} ${client.version}` : name;
  const ua = (client.userAgent || '').trim();
  return ua ? (ua.length > 60 ? `${ua.slice(0, 57)}...` : ua) : null;
}

/** Plain-words reason the MCP port is not open (McpServerErrorCode) or a status call failed. */
export function describeServerError(code: string | undefined, message: string, port?: number): string {
  switch (code) {
    case 'PORT_IN_USE':
      return tr('Cổng {{port}} đang được phần mềm khác dùng. Đổi cổng ở tab Cài đặt rồi thử lại.', { port: port ?? '' });
    case 'EMPLOYEE_MACHINE':
      return tr('Máy này đang đăng nhập bằng tài khoản nhân viên nên không dùng được Kết nối AI Agent. Hãy dùng máy của chủ cửa hàng.');
    case 'REMOTE_WORKSPACE':
      return tr('Bạn đang xem dữ liệu của máy khác. Kết nối AI Agent chỉ chạy với dữ liệu trên máy này.');
    default:
      return message ? tr('Chưa mở được cổng MCP: {{message}}', { message }) : tr('Chưa mở được cổng MCP.');
  }
}

/** Name for the default connection: the agent name, plus " 2", " 3"... while it is taken. Re-exported for the dialog. */
export { uniqueConnectionName } from '../../../shared/mcp/clientCatalog';
