/**
 * "Recent actions" of a Telegram group / channel (channels.getAdminLog, the last 48 hours).
 * The main process turns TL events into the small objects below (services/telegram/channels/manage/groupAdminLog.ts); the sentence is
 * written here, in the renderer, so an employee reads it in their own language. Texts that are also a button or a title somewhere
 * else go through `trc`: a log says what was done ("Deleted a message"), a button what it will do ("Delete message").
 * Test: src/__tests__/telegram/telegramAdminLog.test.ts
 */
import { tr, trc } from '../i18n';
import { formatDateTime } from '../i18n/format';
import {
  telegramAdminRightLabel, telegramPeriodLabel, telegramPermissionLabel,
  type TelegramAdminRightKey, type TelegramGroupPerson, type TelegramPermissionKey, type TelegramReactionMode,
} from './groupManage';

// ─── Filters ──────────────────────────────────────────────────────────────────

/** Filter of the apps → flags of channelAdminLogEventsFilter (GramJS names). */
export const TELEGRAM_ADMIN_LOG_FILTERS = {
  restrictions: ['ban', 'unban', 'kick', 'unkick'],
  admins: ['promote', 'demote'],
  joined: ['join', 'invite'],
  left: ['leave'],
  info: ['info', 'settings'],
  links: ['invites'],
  deleted: ['delete'],
  edited: ['edit'],
  pinned: ['pinned'],
  topics: ['forums'],
  calls: ['groupCall'],
  tags: ['editRank'],
} as const;

export type TelegramAdminLogFilter = keyof typeof TELEGRAM_ADMIN_LOG_FILTERS;

export function telegramAdminLogFilterLabel(filter: TelegramAdminLogFilter, channel: boolean): string {
  switch (filter) {
    case 'restrictions': return tr('Hạn chế, xoá người');
    case 'admins': return tr('Quyền quản trị');
    case 'joined': return channel ? tr('Người theo dõi mới') : tr('Thành viên mới');
    case 'left': return tr('Người rời đi');
    case 'info': return tr('Thông tin và cài đặt');
    case 'links': return trc('nhật ký quản trị', 'Link mời');
    case 'deleted': return trc('nhật ký quản trị', 'Tin đã xoá');
    case 'edited': return tr('Tin đã sửa');
    case 'pinned': return tr('Tin đã ghim');
    case 'topics': return tr('Chủ đề');
    case 'calls': return trc('nhật ký quản trị', 'Cuộc gọi nhóm');
    case 'tags': return tr('Nhãn thành viên');
    default: return filter;
  }
}

/** Filters that make sense here: a channel has no topics, tags or call mutes worth showing. */
export function telegramAdminLogFilters(peerType: string): TelegramAdminLogFilter[] {
  const all = Object.keys(TELEGRAM_ADMIN_LOG_FILTERS) as TelegramAdminLogFilter[];
  if (peerType === 'channel') return all.filter(key => key !== 'topics' && key !== 'tags');
  return all.filter(key => key !== 'topics' || peerType === 'forum');
}

// ─── Events ───────────────────────────────────────────────────────────────────

export type TelegramAdminLogToggle =
  | 'invites' | 'signatures' | 'signatureProfiles' | 'historyHidden' | 'protectedContent' | 'topics' | 'antiSpam'
  | 'autoTranslation' | 'callMuted';

export type TelegramAdminLogAction =
  | { type: 'text'; field: 'title' | 'about' | 'username'; from: string; to: string }
  | { type: 'photo'; removed: boolean }
  | { type: 'toggle'; what: TelegramAdminLogToggle; enabled: boolean }
  | { type: 'message'; action: 'pinned' | 'unpinned' | 'edited' | 'deleted' | 'sent' | 'pollStopped'; msgId: string; sender: string; text: string; before?: string }
  | { type: 'joined' }
  | { type: 'joinedByLink'; link: string }
  | { type: 'joinedByRequest'; link: string; by: string }
  | { type: 'left' }
  | { type: 'invited'; target: string }
  | { type: 'ban'; target: string; state: 'removed' | 'restricted' | 'unblocked' | 'freed'; untilDate: number; lost: TelegramPermissionKey[]; gained: TelegramPermissionKey[] }
  | { type: 'admin'; target: string; state: 'promoted' | 'changed' | 'demoted' | 'owner'; gained: TelegramAdminRightKey[]; lost: TelegramAdminRightKey[]; rank?: { from: string; to: string } }
  | { type: 'permissions'; gained: TelegramPermissionKey[]; lost: TelegramPermissionKey[] }
  | { type: 'period'; what: 'slowMode' | 'autoDelete'; from: number; to: number }
  | { type: 'linkedChat'; title: string; linked: boolean }
  | { type: 'reactions'; mode: TelegramReactionMode; emoticons: string[] }
  | { type: 'link'; action: 'deleted' | 'revoked' | 'edited'; link: string; title: string }
  | { type: 'topic'; action: 'created' | 'edited' | 'deleted' | 'pinned' | 'unpinned' | 'closed' | 'reopened' | 'hidden' | 'shown'; title: string; before?: string }
  | { type: 'call'; action: 'started' | 'ended' | 'muted' | 'unmuted' | 'volume'; target?: string }
  | { type: 'rank'; target: string; from: string; to: string }
  | { type: 'stickers'; removed: boolean; emoji: boolean }
  | { type: 'look' }
  | { type: 'other'; name: string };

export interface TelegramAdminLogEvent {
  id: string;
  /** ms */
  date: number;
  /** Who did it. */
  actor: TelegramGroupPerson;
  action: TelegramAdminLogAction;
}

export interface TelegramAdminLogLine {
  text: string;
  /** Second line: the old value, the rights, the message. */
  detail?: string;
}

function toggleText(what: TelegramAdminLogToggle, enabled: boolean): string {
  switch (what) {
    case 'invites': return enabled ? tr('Cho thành viên thêm người') : tr('Không cho thành viên thêm người');
    case 'signatures': return enabled ? tr('Bật ký tên người đăng') : tr('Tắt ký tên người đăng');
    case 'signatureProfiles': return enabled ? tr('Bật hiện hồ sơ người đăng') : tr('Tắt hiện hồ sơ người đăng');
    case 'historyHidden': return enabled ? tr('Ẩn lịch sử với thành viên mới') : tr('Hiện lịch sử với thành viên mới');
    case 'protectedContent': return enabled ? trc('nhật ký quản trị', 'Chặn sao chép và chuyển tiếp') : tr('Cho phép sao chép và chuyển tiếp');
    case 'topics': return enabled ? tr('Bật chủ đề') : tr('Tắt chủ đề');
    case 'antiSpam': return enabled ? tr('Bật chống spam mạnh tay') : tr('Tắt chống spam mạnh tay');
    case 'autoTranslation': return enabled ? tr('Bật tự động dịch bài đăng') : tr('Tắt tự động dịch bài đăng');
    case 'callMuted': return enabled ? tr('Tắt tiếng người mới vào cuộc gọi') : tr('Cho người mới vào cuộc gọi được nói');
    default: return what;
  }
}

function changeList(gained: string[], lost: string[]): string | undefined {
  const parts = [
    ...(gained.length ? [tr('Thêm: {{list}}', { list: gained.join(', ') })] : []),
    ...(lost.length ? [tr('Bỏ: {{list}}', { list: lost.join(', ') })] : []),
  ];
  return parts.length ? parts.join('\n') : undefined;
}

function quoted(text: string): string {
  return text ? `“${text}”` : '';
}

/** One event as a sentence without its author (the row already shows who did it). */
export function telegramAdminLogLine(action: TelegramAdminLogAction, peerType: string): TelegramAdminLogLine {
  const channel = peerType === 'channel';
  switch (action.type) {
    case 'text': {
      const detail = action.from ? tr('Trước đó: {{value}}', { value: action.from }) : undefined;
      if (action.field === 'title') {
        return {
          text: channel ? tr('Đổi tên kênh thành {{name}}', { name: quoted(action.to) }) : tr('Đổi tên nhóm thành {{name}}', { name: quoted(action.to) }),
          detail,
        };
      }
      if (action.field === 'about') {
        return action.to ? { text: tr('Đổi mô tả thành {{name}}', { name: quoted(action.to) }), detail } : { text: tr('Xoá mô tả'), detail };
      }
      return action.to ? { text: tr('Đổi link công khai thành {{link}}', { link: action.to }), detail } : { text: tr('Bỏ link công khai'), detail };
    }
    case 'photo':
      return { text: action.removed ? tr('Xoá ảnh đại diện') : tr('Đổi ảnh đại diện') };
    case 'toggle':
      return { text: toggleText(action.what, action.enabled) };
    case 'message': {
      const detail = action.text ? (action.sender ? `${action.sender}: ${action.text}` : action.text) : action.sender || undefined;
      switch (action.action) {
        case 'pinned': return { text: trc('nhật ký quản trị', 'Ghim tin nhắn'), detail };
        case 'unpinned': return { text: trc('nhật ký quản trị', 'Bỏ ghim tin nhắn'), detail };
        case 'deleted': return { text: trc('nhật ký quản trị', 'Xoá tin nhắn'), detail };
        case 'pollStopped': return { text: tr('Đóng bình chọn'), detail };
        case 'sent': return { text: trc('nhật ký quản trị', 'Đăng bài'), detail };
        default: return {
          text: trc('nhật ký quản trị', 'Sửa tin nhắn'),
          detail: [detail, action.before ? tr('Trước đó: {{value}}', { value: action.before }) : ''].filter(Boolean).join('\n') || undefined,
        };
      }
    }
    case 'joined':
      return { text: channel ? tr('Tham gia kênh') : tr('Tham gia nhóm') };
    case 'joinedByLink':
      return { text: tr('Tham gia qua link mời'), detail: action.link || undefined };
    case 'joinedByRequest':
      return {
        text: action.by ? tr('Tham gia, do {{name}} duyệt', { name: action.by }) : tr('Tham gia sau khi được duyệt'),
        detail: action.link || undefined,
      };
    case 'left':
      return { text: channel ? tr('Rời kênh') : trc('nhật ký quản trị', 'Rời nhóm') };
    case 'invited':
      return { text: tr('Thêm {{name}}', { name: action.target }) };
    case 'ban': {
      if (action.state === 'removed') {
        return { text: channel ? tr('Xoá {{name}} khỏi kênh', { name: action.target }) : tr('Xoá {{name}} khỏi nhóm', { name: action.target }) };
      }
      if (action.state === 'unblocked') return { text: tr('Bỏ chặn {{name}}', { name: action.target }) };
      if (action.state === 'freed') return { text: tr('Gỡ hạn chế của {{name}}', { name: action.target }) };
      return {
        text: action.untilDate
          ? tr('Hạn chế {{name}} đến {{time}}', { name: action.target, time: formatDateTime(action.untilDate * 1000, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) })
          : trc('nhật ký quản trị', 'Hạn chế {{name}}', { name: action.target }),
        detail: changeList(action.gained.map(telegramPermissionLabel), action.lost.map(telegramPermissionLabel)),
      };
    }
    case 'admin': {
      const rights = changeList(
        action.gained.map(key => telegramAdminRightLabel(key, peerType)),
        action.lost.map(key => telegramAdminRightLabel(key, peerType)),
      );
      const rank = action.rank && action.rank.from !== action.rank.to
        ? (action.rank.to ? tr('Chức danh: {{value}}', { value: action.rank.to }) : tr('Bỏ chức danh {{value}}', { value: action.rank.from }))
        : '';
      const detail = [rights, rank].filter(Boolean).join('\n') || undefined;
      if (action.state === 'owner') return { text: tr('Chuyển quyền sở hữu cho {{name}}', { name: action.target }) };
      if (action.state === 'promoted') return { text: trc('nhật ký quản trị', 'Đặt {{name}} làm quản trị viên', { name: action.target }), detail };
      if (action.state === 'demoted') return { text: tr('Gỡ quyền quản trị của {{name}}', { name: action.target }) };
      return { text: tr('Sửa quyền quản trị của {{name}}', { name: action.target }), detail };
    }
    case 'permissions':
      return {
        text: tr('Đổi quyền của thành viên'),
        detail: changeList(action.gained.map(telegramPermissionLabel), action.lost.map(telegramPermissionLabel)),
      };
    case 'period': {
      const detail = action.from ? tr('Trước đó: {{value}}', { value: telegramPeriodLabel(action.from) }) : undefined;
      if (action.what === 'slowMode') {
        return { text: action.to ? tr('Đặt chế độ chậm {{time}}', { time: telegramPeriodLabel(action.to) }) : tr('Tắt chế độ chậm'), detail };
      }
      return { text: action.to ? tr('Đặt tự xoá tin nhắn sau {{time}}', { time: telegramPeriodLabel(action.to) }) : tr('Tắt tự xoá tin nhắn'), detail };
    }
    case 'linkedChat': {
      const detail = action.title || undefined;
      if (channel) return { text: action.linked ? tr('Gắn nhóm thảo luận') : tr('Gỡ nhóm thảo luận'), detail };
      return { text: action.linked ? tr('Gắn nhóm với kênh') : tr('Gỡ nhóm khỏi kênh'), detail };
    }
    case 'reactions':
      if (action.mode === 'none') return { text: tr('Tắt thả cảm xúc') };
      if (action.mode === 'some') return { text: tr('Đổi cảm xúc được dùng'), detail: action.emoticons.join(' ') || undefined };
      return { text: action.mode === 'official' ? tr('Cho thả mọi cảm xúc có sẵn của Telegram') : tr('Cho thả mọi cảm xúc') };
    case 'link': {
      const detail = [action.title, action.link].filter(Boolean).join('\n') || undefined;
      if (action.action === 'deleted') return { text: tr('Xoá link mời đã thu hồi'), detail };
      if (action.action === 'revoked') return { text: tr('Thu hồi link mời'), detail };
      return { text: trc('nhật ký quản trị', 'Sửa link mời'), detail };
    }
    case 'topic': {
      const name = quoted(action.title);
      switch (action.action) {
        case 'created': return { text: tr('Tạo chủ đề {{name}}', { name }) };
        case 'deleted': return { text: tr('Xoá chủ đề {{name}}', { name }) };
        case 'pinned': return { text: tr('Ghim chủ đề {{name}}', { name }) };
        case 'unpinned': return { text: tr('Bỏ ghim chủ đề {{name}}', { name }) };
        case 'closed': return { text: tr('Đóng chủ đề {{name}}', { name }) };
        case 'reopened': return { text: tr('Mở lại chủ đề {{name}}', { name }) };
        case 'hidden': return { text: tr('Ẩn chủ đề {{name}}', { name }) };
        case 'shown': return { text: tr('Hiện lại chủ đề {{name}}', { name }) };
        default: return {
          text: tr('Sửa chủ đề {{name}}', { name }),
          detail: action.before && action.before !== action.title ? tr('Trước đó: {{value}}', { value: action.before }) : undefined,
        };
      }
    }
    case 'call':
      switch (action.action) {
        case 'started': return { text: channel ? tr('Bắt đầu phát trực tiếp') : tr('Mở cuộc gọi nhóm') };
        case 'ended': return { text: channel ? tr('Kết thúc phát trực tiếp') : tr('Kết thúc cuộc gọi nhóm') };
        case 'muted': return { text: tr('Tắt tiếng {{name}} trong cuộc gọi', { name: action.target || '' }) };
        case 'unmuted': return { text: tr('Bật tiếng {{name}} trong cuộc gọi', { name: action.target || '' }) };
        default: return { text: tr('Chỉnh âm lượng của {{name}}', { name: action.target || '' }) };
      }
    case 'rank':
      return {
        text: action.to
          ? tr('Đặt nhãn của {{name}} là {{value}}', { name: action.target, value: quoted(action.to) })
          : tr('Bỏ nhãn của {{name}}', { name: action.target }),
        detail: action.from ? tr('Trước đó: {{value}}', { value: action.from }) : undefined,
      };
    case 'stickers':
      if (action.emoji) return { text: action.removed ? tr('Bỏ bộ emoji của nhóm') : tr('Đổi bộ emoji của nhóm') };
      return { text: action.removed ? tr('Bỏ bộ sticker của nhóm') : tr('Đổi bộ sticker của nhóm') };
    case 'look':
      return { text: channel ? tr('Đổi giao diện của kênh') : tr('Đổi giao diện của nhóm') };
    default:
      return { text: trc('nhật ký quản trị', 'Thao tác khác'), detail: action.name || undefined };
  }
}
