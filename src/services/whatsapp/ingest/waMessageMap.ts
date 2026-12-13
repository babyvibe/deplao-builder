/**
 * Pure mapping of a bridge Message (docs/bridges/whatsapp-rpc.md 5, Message) to the shared messages row.
 *
 * Stored shape (what the WhatsApp bubbles read, see WaStoredAttachment / WaStoredMeta):
 *  - messages.msg_type: text, image, video, gif, voice, audio, file, sticker, location, contact, poll, event, system,
 *    unsupported, unavailable;
 *  - messages.content: the WhatsApp text as sent (markers like *bold* kept; render with shared/whatsapp/formatting), the
 *    caption of media, or a readable line for location / contact / poll / event / system rows;
 *  - messages.attachments: JSON array of the media items (mediaRef kept for later download / forward), plus at most one
 *    `poll` item (Telegram poll shape: question, answers[{text, option, voters, chosen}], total_voters) and one `wa` meta
 *    item (quote, mentions, forwarded, view once, disappearing timer, location, vCards, link preview, event, system,
 *    newsletter counters).
 */
import { tr } from '../../../shared/i18n';
import { whatsAppPlainText } from '../../../shared/whatsapp/formatting';
import { normalizeWaJid, parseWaJid } from '../../../shared/whatsapp/jid';
import type { WaAttachment, WaMessage, WaTemplate } from '../../../models/whatsapp';

export interface WaStoredAttachment {
  type: WaAttachment['kind'];
  mimetype?: string;
  name?: string;
  fileName?: string;
  size?: number;
  width?: number;
  height?: number;
  duration?: number;
  pageCount?: number;
  waveform?: string;
  thumbnail?: string;
  animated?: boolean;
  lottie?: boolean;
  mediaRef: WaAttachment['mediaRef'];
}

export interface WaStoredPollAnswer { text: string; option: string; voters: number; chosen: boolean; recent_voters: string[] }

export interface WaStoredPoll {
  type: 'poll';
  id: string;
  question: string;
  multiple_choice: boolean;
  selectable_count: number;
  closed: false;
  total_voters: number;
  answers: WaStoredPollAnswer[];
}

export interface WaStoredMeta {
  type: 'wa';
  quote?: { id: string; sender?: string; chat?: string; type?: string; text?: string };
  mentions?: string[];
  mentionAll?: boolean;
  forwarded?: boolean;
  forwardingScore?: number;
  viewOnce?: boolean;
  ephemeral?: boolean;
  expirationSec?: number;
  /** ms: when a disappearing message goes away (send time + timer). */
  expiresAt?: number;
  edited?: boolean;
  linkPreview?: WaMessage['linkPreview'];
  location?: WaMessage['location'];
  contacts?: WaMessage['contacts'];
  event?: Record<string, any>;
  system?: WaMessage['system'];
  /** Business message parts (title, footer, buttons, list rows); the body is the row content. */
  template?: WaTemplate;
  newsletter?: { serverId: number; views?: number; reactions?: Record<string, number> };
  unsupported?: string;
  /** Sender's push name as the message carried it. */
  pushName?: string;
}

const MSG_TYPE: Record<string, string> = {
  text: 'text', image: 'image', video: 'video', gif: 'gif', voice: 'voice', audio: 'audio', document: 'file',
  sticker: 'sticker', location: 'location', contact: 'contact', poll: 'poll', event: 'event', system: 'system',
  unsupported: 'unsupported', unavailable: 'unavailable',
};

export function waMsgType(type: unknown): string {
  return MSG_TYPE[String(type || '')] || 'unsupported';
}

export const WA_MEDIA_MSG_TYPES = new Set(['image', 'video', 'gif', 'voice', 'audio', 'file', 'sticker']);

export function waStoredAttachment(a: WaAttachment): WaStoredAttachment {
  const out: WaStoredAttachment = { type: a.kind, mediaRef: a.mediaRef };
  if (a.mimetype) out.mimetype = a.mimetype;
  if (a.fileName) { out.name = a.fileName; out.fileName = a.fileName; }
  if (a.size) out.size = a.size;
  if (a.width) out.width = a.width;
  if (a.height) out.height = a.height;
  if (a.durationSec) out.duration = a.durationSec;
  if (a.pageCount) out.pageCount = a.pageCount;
  if (a.waveform) out.waveform = a.waveform;
  if (a.thumbnail) out.thumbnail = a.thumbnail;
  if (a.animated) out.animated = true;
  if (a.lottie) out.lottie = true;
  return out;
}

export function waPollAttachment(msgId: string, poll: NonNullable<WaMessage['poll']>): WaStoredPoll {
  const selectable = Number(poll.selectableCount) || 0;
  return {
    type: 'poll', id: msgId, question: String(poll.name || ''), multiple_choice: selectable !== 1,
    selectable_count: selectable, closed: false, total_voters: 0,
    answers: (poll.options || []).map((text) => ({ text: String(text), option: String(text), voters: 0, chosen: false, recent_voters: [] })),
  };
}

const EPHEMERAL_LABEL = (sec: number): string => {
  if (sec >= 7776000) return tr('90 ngày');
  if (sec >= 604800) return tr('7 ngày');
  if (sec >= 86400) return tr('24 giờ');
  return tr('{{count}} giây', { count: sec });
};

/** Names for system lines: who a JID is, and whether it is this account. */
export interface WaTextContext {
  /** Display name of a person JID ('' / null when nothing is known about them). */
  nameOf?: (jid: string) => string | undefined | null;
  isSelf?: (jid: string) => boolean;
}

/**
 * History stub types that mean something to a user (bridge: stubMessage). Every other stub (end-to-end and business notices,
 * verification changes...) is "quiet": never a conversation preview, and not stored except the end-to-end notice.
 */
const MEANINGFUL_STUBS = new Set([
  'REVOKE', 'ADMIN_REVOKE', 'GROUP_CREATE', 'GROUP_CHANGE_SUBJECT', 'GROUP_CHANGE_ICON', 'GROUP_CHANGE_DESCRIPTION',
  'GROUP_CHANGE_INVITE_LINK', 'GROUP_CHANGE_RESTRICT', 'GROUP_CHANGE_ANNOUNCE', 'GROUP_PARTICIPANT_ADD', 'GROUP_PARTICIPANT_REMOVE',
  'GROUP_PARTICIPANT_PROMOTE', 'GROUP_PARTICIPANT_DEMOTE', 'GROUP_PARTICIPANT_INVITE', 'GROUP_PARTICIPANT_LEAVE',
  'GROUP_PARTICIPANT_CHANGE_NUMBER', 'GROUP_DELETE', 'CHANGE_EPHEMERAL_SETTING', 'DISAPPEARING_MODE', 'INDIVIDUAL_CHANGE_NUMBER',
  // Join requests and joins through a community (same list as the bridge's meaningfulStubs)
  'GROUP_PARTICIPANT_ADD_REQUEST_JOIN', 'GROUP_PARTICIPANT_ACCEPT', 'GROUP_PARTICIPANT_LINKED_GROUP_JOIN',
  'GROUP_PARTICIPANT_JOINED_GROUP_AND_PARENT_GROUP', 'GROUP_MEMBERSHIP_JOIN_APPROVAL_REQUEST', 'COMMUNITY_CREATE',
]);

export function waStubIsMeaningful(stubType: string): boolean {
  const stub = String(stubType || '');
  if (!stub) return true;
  if (MEANINGFUL_STUBS.has(stub) || stub.startsWith('CALL_MISSED')) return true;
  if (stub.startsWith('GROUP_') && stub.includes('REQUEST')) return true;
  return stub.startsWith('COMMUNITY_') && /LINK|CREATE|PARENT/.test(stub);
}

/**
 * A system row that must never become the conversation preview: end-to-end notice, security code change, business / verification
 * notices. Rows from older bridges carry no `quiet` flag: the stub type decides.
 */
export function isQuietWaSystem(system: WaMessage['system'] | undefined): boolean {
  if (!system) return false;
  const data: Record<string, any> = system.data || {};
  if (typeof data.quiet === 'boolean') return data.quiet;
  if (system.kind === 'e2eNotice' || system.kind === 'identityChange') return true;
  return !!data.stubType && !waStubIsMeaningful(String(data.stubType));
}

/** A quiet system row worth keeping in the chat (and as the anchor of older-history requests): the end-to-end notice. */
export function keepsQuietWaSystem(system: WaMessage['system'] | undefined): boolean {
  return system?.kind === 'e2eNotice' || system?.kind === 'identityChange';
}

function personLabel(jid: unknown, ctx: WaTextContext | undefined): string {
  const j = normalizeWaJid(String(jid || ''));
  if (!j) return '';
  if (ctx?.isSelf?.(j)) return tr('Bạn');
  const name = ctx?.nameOf?.(j);
  if (name) return name;
  const p = parseWaJid(j);
  return p?.kind === 'user' ? `+${p.user}` : tr('Một thành viên');
}

/** Group change line of a history stub (live changes come as groupInfo and carry their text). */
function groupNoticeText(data: Record<string, any>, ctx: WaTextContext | undefined): string {
  const stub = String(data.stubType || '');
  if (!stub) return String(data.text || '') || tr('Thông tin nhóm đã thay đổi');
  const params: string[] = Array.isArray(data.params) ? data.params.map((p: unknown) => String(p ?? '')) : [];
  const actorJid = data.actor ? normalizeWaJid(String(data.actor)) : '';
  const actor = data.actorIsMe ? tr('Bạn') : (actorJid ? personLabel(actorJid, ctx) : '');
  const who = actor || tr('Ai đó');
  const people = () => params.filter((p) => p.includes('@')).map((p) => personLabel(p, ctx)).filter(Boolean).join(', ');
  const actorIsTarget = !!actorJid && params.some((p) => normalizeWaJid(p) === actorJid);
  switch (stub) {
    case 'GROUP_CREATE': return tr('{{name}} đã tạo nhóm "{{title}}"', { name: who, title: params[0] || '' });
    case 'GROUP_CHANGE_SUBJECT': return tr('{{name}} đã đổi tên nhóm thành "{{title}}"', { name: who, title: params[0] || '' });
    case 'GROUP_CHANGE_ICON':
      return params[0] === 'remove' ? tr('{{name}} đã xoá ảnh nhóm', { name: who }) : tr('{{name}} đã đổi ảnh nhóm', { name: who });
    case 'GROUP_CHANGE_DESCRIPTION': return tr('{{name}} đã đổi mô tả nhóm', { name: who });
    case 'GROUP_CHANGE_INVITE_LINK': return tr('{{name}} đã đặt lại link mời của nhóm', { name: who });
    case 'GROUP_CHANGE_RESTRICT':
      return params[0] === 'off' ? tr('Mọi thành viên được sửa thông tin nhóm') : tr('Chỉ quản trị viên được sửa thông tin nhóm');
    case 'GROUP_CHANGE_ANNOUNCE':
      return params[0] === 'off' ? tr('Mọi thành viên được gửi tin nhắn') : tr('Chỉ quản trị viên được gửi tin nhắn');
    case 'GROUP_PARTICIPANT_ADD': {
      const names = people() || tr('Một thành viên');
      return !actor || actorIsTarget ? tr('{{names}} đã tham gia nhóm', { names }) : tr('{{name}} đã thêm {{names}}', { name: actor, names });
    }
    case 'GROUP_PARTICIPANT_REMOVE': {
      const names = people() || tr('Một thành viên');
      return !actor || actorIsTarget ? tr('{{names}} đã rời nhóm', { names }) : tr('{{name}} đã xoá {{names}}', { name: actor, names });
    }
    case 'GROUP_PARTICIPANT_LEAVE': return tr('{{names}} đã rời nhóm', { names: people() || who });
    case 'GROUP_PARTICIPANT_PROMOTE': return tr('{{names}} đã trở thành quản trị viên', { names: people() || who });
    case 'GROUP_PARTICIPANT_DEMOTE': return tr('{{names}} không còn là quản trị viên', { names: people() || who });
    case 'GROUP_PARTICIPANT_INVITE': return tr('{{names}} đã tham gia bằng link mời', { names: people() || who });
    case 'GROUP_PARTICIPANT_CHANGE_NUMBER': return tr('{{names}} đã đổi số điện thoại', { names: actor || people() || who });
    case 'GROUP_PARTICIPANT_ACCEPT': return tr('{{names}} đã được duyệt vào nhóm', { names: people() || who });
    case 'GROUP_PARTICIPANT_LINKED_GROUP_JOIN':
    case 'GROUP_PARTICIPANT_JOINED_GROUP_AND_PARENT_GROUP':
      return tr('{{names}} đã tham gia nhóm', { names: people() || who });
    case 'GROUP_DELETE': return tr('Nhóm đã bị xoá');
    case 'COMMUNITY_CREATE':
      return params[0] ? tr('{{name}} đã tạo cộng đồng "{{title}}"', { name: who, title: params[0] }) : tr('{{name}} đã tạo cộng đồng', { name: who });
    default:
      if (stub.startsWith('GROUP_') && stub.includes('REQUEST')) return tr('{{names}} muốn tham gia nhóm', { names: people() || who });
      if (stub.startsWith('COMMUNITY_')) return tr('Thông tin cộng đồng đã thay đổi');
      return String(data.text || '') || tr('Thông tin nhóm đã thay đổi');
  }
}

/** Readable line of a system message (call log, group notice, timer change, pin...). */
export function waSystemText(system: WaMessage['system'] | undefined, ctx?: WaTextContext): string {
  const kind = String(system?.kind || '');
  const data: Record<string, any> = system?.data || {};
  const stub = String(data.stubType || '');
  switch (kind) {
    case 'call': {
      // History stubs (CALL_MISSED_VIDEO...) from older bridges only carry the stub type
      const video = data.video !== undefined ? !!data.video : stub.includes('VIDEO');
      if (data.outcome === 'missed' || data.outcome === 'rejected' || !Number(data.durationSec)) {
        return video ? tr('Cuộc gọi video nhỡ') : tr('Cuộc gọi thoại nhỡ');
      }
      const minutes = Math.max(1, Math.round(Number(data.durationSec) / 60));
      return video ? tr('Cuộc gọi video ({{count}} phút)', { count: minutes }) : tr('Cuộc gọi thoại ({{count}} phút)', { count: minutes });
    }
    case 'ephemeralSetting': {
      const raw = data.expirationSec ?? (Array.isArray(data.params) ? data.params[0] : 0);
      const sec = Number(raw) || 0;
      return sec > 0 ? tr('Đã bật tin nhắn tự huỷ: {{time}}', { time: EPHEMERAL_LABEL(sec) }) : tr('Đã tắt tin nhắn tự huỷ');
    }
    case 'pinMessage':
      return data.pin === false ? tr('Đã bỏ ghim một tin nhắn') : tr('Đã ghim một tin nhắn');
    case 'identityChange':
      return tr('Mã bảo mật đã thay đổi');
    case 'e2eNotice':
      return tr('Tin nhắn được mã hoá đầu cuối');
    case 'groupNotice':
      return groupNoticeText(data, ctx);
    case 'requestPhoneNumber':
      return tr('Yêu cầu chia sẻ số điện thoại');
    case 'scheduledCall':
      return data.title ? tr('Cuộc gọi đã lên lịch: {{title}}', { title: String(data.title) }) : tr('Cuộc gọi đã lên lịch');
    case 'revoked':
      return tr('Tin nhắn đã bị thu hồi');
    default: {
      if (stub === 'INDIVIDUAL_CHANGE_NUMBER') {
        const actor = data.actorIsMe ? tr('Bạn') : (data.actor ? personLabel(data.actor, ctx) : '');
        return tr('{{names}} đã đổi số điện thoại', { names: actor || tr('Ai đó') });
      }
      return tr('Thông báo hệ thống');
    }
  }
}

/** Keeps the button / row fields the bubble reads (drops empty buttons). */
function sanitizeTemplate(t: WaTemplate | undefined): WaTemplate | undefined {
  if (!t || typeof t !== 'object') return undefined;
  const out: WaTemplate = { kind: String(t.kind || 'template') };
  if (t.title) out.title = String(t.title);
  if (t.footer) out.footer = String(t.footer);
  const buttons = (Array.isArray(t.buttons) ? t.buttons : [])
    .filter((b) => b && String(b.text || '').trim())
    .map((b) => ({
      kind: String(b.kind || 'other'), text: String(b.text),
      ...(b.url ? { url: String(b.url) } : {}), ...(b.phone ? { phone: String(b.phone) } : {}), ...(b.code ? { code: String(b.code) } : {}),
    }));
  if (buttons.length) out.buttons = buttons;
  const rows = (Array.isArray(t.rows) ? t.rows : [])
    .filter((r) => r && String(r.title || '').trim())
    .map((r) => ({ title: String(r.title), ...(r.description ? { description: String(r.description) } : {}), ...(r.section ? { section: String(r.section) } : {}) }));
  if (rows.length) out.rows = rows;
  return out;
}

export interface WaMappedMessage {
  msgType: string;
  content: string;
  attachments: Array<WaStoredAttachment | WaStoredPoll | WaStoredMeta>;
  replyToId?: string;
  meta: WaStoredMeta;
}

/** Maps the content of a bridge Message (ids / thread / sender are resolved by the caller). */
export function mapWaMessage(m: WaMessage & Record<string, any>, ctx?: WaTextContext): WaMappedMessage {
  // A history "deleted message" stub is the deleted message itself: stored like a live revoke (recalled row)
  const msgType = m.type === 'system' && m.system?.kind === 'revoked' ? 'recalled' : waMsgType(m.type);
  const meta: WaStoredMeta = { type: 'wa' };
  if (m.quote?.id) meta.quote = { ...m.quote, ...(m.quote.sender ? { sender: normalizeWaJid(m.quote.sender) } : {}) };
  const mentions = (m.mentions || []).map(normalizeWaJid).filter(Boolean);
  if (mentions.length) meta.mentions = mentions;
  if (m.mentionAll) meta.mentionAll = true;
  if (m.forwarded) meta.forwarded = true;
  if (m.forwardingScore) meta.forwardingScore = m.forwardingScore;
  if (m.viewOnce) meta.viewOnce = true;
  if (m.ephemeral) meta.ephemeral = true;
  if (m.expirationSec) {
    meta.expirationSec = m.expirationSec;
    meta.expiresAt = Number(m.timestamp || 0) + m.expirationSec * 1000;
  }
  if (m.edited) meta.edited = true;
  if (m.linkPreview?.url) meta.linkPreview = m.linkPreview;
  if (m.location) meta.location = m.location;
  if (m.contacts?.length) meta.contacts = m.contacts;
  if (m.event) meta.event = m.event;
  if (m.system) meta.system = m.system;
  const template = sanitizeTemplate(m.template);
  if (template) meta.template = template;
  if (m.newsletter) meta.newsletter = m.newsletter;
  if (m.unsupported) meta.unsupported = String(m.unsupported);
  if (m.pushName) meta.pushName = m.pushName;

  let content = String(m.text || '');
  switch (msgType) {
    case 'location': {
      const loc = m.location;
      content = content || loc?.name || loc?.address || (loc ? `${loc.latitude}, ${loc.longitude}` : '');
      break;
    }
    case 'contact':
      content = content || (m.contacts || []).map((c) => c.displayName).filter(Boolean).join(', ');
      break;
    case 'poll':
      content = content || String(m.poll?.name || '');
      break;
    case 'event':
      content = content || String(m.event?.name || '');
      break;
    case 'system':
      content = waSystemText(m.system, ctx);
      break;
    case 'recalled':
      content = '';
      break;
    case 'unsupported':
      content = tr('Tin nhắn này chưa xem được trong Deplao, hãy mở WhatsApp trên điện thoại');
      break;
    case 'unavailable':
      content = tr('Đang chờ tin nhắn này. Có thể mất một lúc.');
      break;
    default:
      // Business message without a body: its title is the text
      if (!content && template?.title) content = template.title;
      break;
  }

  const attachments: WaMappedMessage['attachments'] = (m.attachments || []).filter((a) => a?.mediaRef).map(waStoredAttachment);
  if (msgType === 'poll' && m.poll) attachments.push(waPollAttachment(String(m.id), m.poll));
  if (Object.keys(meta).length > 1) attachments.push(meta);
  return { msgType, content, attachments, ...(m.quote?.id ? { replyToId: String(m.quote.id) } : {}), meta };
}

/** Conversation list / notification text of a stored message. */
export function waPreview(msgType: string, content: string, attachments: any[] = [], nameOf?: (jid: string) => string | undefined | null): string {
  const meta = attachments.find((a) => a?.type === 'wa') as WaStoredMeta | undefined;
  const plain = content ? whatsAppPlainText(content, { mentions: meta?.mentions, nameOf }) : '';
  const media = attachments.find((a) => a?.mediaRef) as WaStoredAttachment | undefined;
  const withCaption = (label: string) => (plain ? `${label} ${plain}` : label);
  if (meta?.viewOnce && media) return tr('Ảnh / video xem một lần');
  switch (msgType) {
    case 'image': return withCaption(tr('[Hình ảnh]'));
    case 'video': return withCaption(tr('[Video]'));
    case 'gif': return withCaption('[GIF]');
    case 'voice': return tr('[Tin nhắn thoại]');
    case 'audio': return tr('[Âm thanh]');
    case 'file': return `[${tr('Tệp')}] ${media?.name || plain || ''}`.trim();
    case 'sticker': return tr('[Sticker]');
    case 'location': return withCaption(tr('[Vị trí]'));
    case 'contact': return withCaption(tr('[Danh thiếp]'));
    case 'poll': return withCaption(tr('[Bình chọn]'));
    case 'event': return withCaption(tr('[Sự kiện]'));
    case 'recalled': return tr('Tin nhắn đã bị thu hồi');
    default: return plain || content;
  }
}
