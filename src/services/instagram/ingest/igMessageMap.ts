/**
 * Pure mapping of a bridge Message (docs/bridges/instagram-rpc.md) onto a row of the shared messages table:
 * msg_type, content, attachments JSON (the shape the bubbles of the bridge channels read: { type, url, id, previewUrl,
 * width, height, duration, mimeType... } + Instagram extras), conversation preview, quote, reactions.
 *
 * msg_type: text | image (one or more photos) | album (photos + videos) | video | voice | audio | gif | sticker |
 * ig.share (shared post / reel / story / profile / link card) | system (admin line). View-once / replay media keep
 * image / video with `viewOnce` on the attachment. Unknown content: text "Tin chưa hỗ trợ" + an `ig.unsupported` entry.
 */
import type { IgAttachment, IgMessage, IgShare } from '../../../models/instagram';
import { tr } from '../../../shared/i18n';
import { igShareDedupeKey, igSharePreviewText, igShareTargetUrl, igShareType } from '../../../shared/instagram/xma';
import { mentionAttachments } from '../../../shared/facebook/facebookSpecialMessages';

export const IG_SHARE_MSG_TYPE = 'ig.share';
export const IG_SHARE_ATTACHMENT = 'ig.share';
export const IG_UNSUPPORTED_ATTACHMENT = 'ig.unsupported';
export const IG_ADMIN_ATTACHMENT = 'ig.admin';

/** Bridge message with the extra fields the bridge sends beyond the model (sender profile, reaction ids...). */
export type IgWireMessage = IgMessage & {
  sender?: { id?: string; igid?: string; username?: string; fullName?: string; avatarUrl?: string };
  reactions?: Array<{ senderId: string; emoji: string; timestamp?: number; reactionId?: string }>;
  share?: IgShare & { eyebrow?: string };
};

export interface IgReactionsJson {
  total: number;
  lastReact: string;
  lastByUser?: Record<string, string>;
  emoji: Record<string, { total: number; users: Record<string, number> }>;
  /** Instagram reaction log id -> reactor (a removal may carry only the log id). */
  reactionIds?: Record<string, string>;
}

export interface IgMappedMessage {
  msgType: string;
  content: string;
  /** Conversation list text (no sender prefix). */
  preview: string;
  attachments: any[];
  replyToId: string | null;
  quoteData: string | null;
  reactions: IgReactionsJson | null;
  /** Disappearing message: ms between the message time and its expiry. */
  ttl: number;
  isEdited: boolean;
  /** Reaction log lines ("X reacted ❤️") are not stored (the reaction itself is). */
  skip: boolean;
  shareKey: string;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** One bridge attachment -> one bubble attachment. */
export function mapIgAttachment(att: IgAttachment, fallbackId: string): Record<string, any> {
  const ref = att.ref || ({} as any);
  const out: Record<string, any> = {
    type: att.kind || 'file',
    url: att.url || '',
    id: String(ref.attachmentId || ref.mediaId || `${fallbackId}_${num(ref.index)}`),
  };
  if (att.previewUrl) out.previewUrl = att.previewUrl;
  if (att.fallbackUrl) out.fallbackUrl = att.fallbackUrl;
  if (att.width) out.width = num(att.width);
  if (att.height) out.height = num(att.height);
  if (att.durationMs) {
    out.durationMs = num(att.durationMs);
    out.duration = Math.round(num(att.durationMs) / 1000);
  }
  if (Array.isArray(att.waveform) && att.waveform.length) out.waveform = att.waveform.map(num);
  if (att.mime) out.mimeType = att.mime;
  if (att.fileName) out.name = att.fileName;
  if (att.size) out.fileSize = num(att.size);
  if (att.altText) out.altText = att.altText;
  if (att.urlExpiresAt) out.urlExpiresAt = num(att.urlExpiresAt);
  // Enough for downloadMedia / refreshMediaUrl / fetchReel later (expired CDN link).
  if (att.ref) out.ref = att.ref;
  return out;
}

function mapShare(share: IgShare & { eyebrow?: string }, msgId: string): Record<string, any> {
  const type = igShareType(share);
  const preview = share.preview ? mapIgAttachment(share.preview, msgId) : null;
  return {
    type: IG_SHARE_ATTACHMENT,
    shareType: type,
    id: igShareDedupeKey(share) || `${msgId}_share`,
    url: preview?.url || '',
    ...(preview?.previewUrl ? { previewUrl: preview.previewUrl } : {}),
    ...(preview?.width ? { width: preview.width } : {}),
    ...(preview?.height ? { height: preview.height } : {}),
    ...(share.title ? { title: share.title } : {}),
    ...(share.subtitle ? { subtitle: share.subtitle } : {}),
    ...(share.caption ? { caption: share.caption } : {}),
    ...(share.headerTitle ? { headerTitle: share.headerTitle } : {}),
    ...(share.headerSubtitle ? { headerSubtitle: share.headerSubtitle } : {}),
    ...(share.headerIconUrl ? { headerIconUrl: share.headerIconUrl } : {}),
    ...(share.eyebrow ? { eyebrow: share.eyebrow } : {}),
    targetUrl: igShareTargetUrl(share),
    ...(share.targetId ? { targetId: share.targetId } : {}),
    ...(share.buttons?.length ? { buttons: share.buttons } : {}),
    ...(share.media?.length ? { media: share.media.map((m) => mapIgAttachment(m, msgId)) } : {}),
    ...(preview ? { preview } : {}),
    ...(share.unavailable ? { unavailable: true } : {}),
  };
}

const KIND_LABEL: Record<string, () => string> = {
  image: () => tr('[Hình ảnh]'),
  video: () => tr('[Video]'),
  album: () => tr('[Album]'),
  voice: () => tr('[Tin nhắn thoại]'),
  audio: () => tr('[Âm thanh]'),
  gif: () => tr('[GIF]'),
  sticker: () => tr('[Sticker]'),
  raven_image: () => tr('[Ảnh xem 1 lần]'),
  raven_video: () => tr('[Video xem 1 lần]'),
};

/** Reactions of a message in the shared format ({ total, lastReact, emoji: { e: { total, users } } }), one per person. */
export function buildIgReactions(list: IgWireMessage['reactions'] | null | undefined): IgReactionsJson | null {
  if (!Array.isArray(list) || !list.length) return null;
  const json: IgReactionsJson = { total: 0, lastReact: '', lastByUser: {}, emoji: {}, reactionIds: {} };
  let lastTs = -1;
  for (const r of list) {
    const user = String(r?.senderId || '');
    const emoji = String(r?.emoji || '');
    if (!user || !emoji) continue;
    setIgReaction(json, user, emoji, r.reactionId);
    if (num(r.timestamp) >= lastTs) {
      lastTs = num(r.timestamp);
      json.lastReact = emoji;
    }
  }
  return json.total ? json : null;
}

/** Sets (or with an empty emoji removes) the one reaction of a person. Mutates and returns `json`. */
export function setIgReaction(json: IgReactionsJson, userId: string, emoji: string, reactionId?: string): IgReactionsJson {
  for (const key of Object.keys(json.emoji)) {
    const count = json.emoji[key].users[userId] || 0;
    if (!count) continue;
    json.emoji[key].total -= count;
    json.total -= count;
    delete json.emoji[key].users[userId];
    if (json.emoji[key].total <= 0) delete json.emoji[key];
  }
  if (json.lastByUser) delete json.lastByUser[userId];
  if (json.reactionIds) {
    for (const [id, user] of Object.entries(json.reactionIds)) if (user === userId) delete json.reactionIds[id];
  }
  if (emoji) {
    const slot = json.emoji[emoji] || (json.emoji[emoji] = { total: 0, users: {} });
    slot.total += 1;
    slot.users[userId] = 1;
    json.total += 1;
    json.lastReact = emoji;
    json.lastByUser = { ...(json.lastByUser || {}), [userId]: emoji };
    if (reactionId) json.reactionIds = { ...(json.reactionIds || {}), [reactionId]: userId };
  } else if (!json.total) {
    json.lastReact = '';
  }
  return json;
}

/**
 * The chat window reads my own reaction under the account id (like WhatsApp and Zalo), while Instagram names me by my
 * Instagram user id: moves that entry to the account id, so my reaction is never counted twice. Mutates and returns `json`.
 */
export function ownIgReactionKey(json: IgReactionsJson, selfId: string, accountId: string): IgReactionsJson {
  if (!selfId || !accountId || selfId === accountId) return json;
  const mine = json.lastByUser?.[selfId] || Object.keys(json.emoji).find((e) => json.emoji[e]?.users?.[selfId]) || '';
  if (!mine) return json;
  const reactionId = Object.keys(json.reactionIds || {}).find((id) => json.reactionIds?.[id] === selfId);
  const lastReact = json.lastReact;
  setIgReaction(json, selfId, '');
  setIgReaction(json, accountId, mine, reactionId);
  if (lastReact) json.lastReact = lastReact;
  return json;
}

export function parseIgReactions(raw: unknown): IgReactionsJson {
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw;
    if (parsed && typeof parsed === 'object' && (parsed as any).emoji && typeof (parsed as any).emoji === 'object') {
      return { total: 0, lastReact: '', ...(parsed as any) };
    }
  } catch { /* empty */ }
  return { total: 0, lastReact: '', emoji: {} };
}

/** Maps a bridge message; `quoted` = stored row of the replied message when Deplao has it. */
export function mapIgMessage(
  msg: IgWireMessage,
  quoted?: { content?: string; msg_type?: string; sender_id?: string } | null,
  now: number = Date.now(),
): IgMappedMessage {
  const id = String(msg.id || '');
  const text = String(msg.text || '');
  const attachments: any[] = [];
  let msgType = 'text';
  let content = text;
  let preview = text;
  let skip = false;
  let shareKey = '';

  const media = (msg.attachments || []).map((a) => mapIgAttachment(a, id));
  switch (msg.kind) {
    case 'image':
    case 'video':
    case 'gif':
    case 'sticker':
    case 'voice':
    case 'audio': {
      msgType = msg.kind;
      attachments.push(...media);
      preview = KIND_LABEL[msg.kind]();
      // Sticker / GIF alt text is not a caption.
      if (msg.kind === 'sticker' || msg.kind === 'gif') content = '';
      else if (text) preview = `${preview} ${text}`;
      break;
    }
    case 'album': {
      msgType = media.length && media.every((a) => a.type === 'image') ? 'image' : 'album';
      attachments.push(...media);
      preview = KIND_LABEL.album();
      break;
    }
    case 'music_sticker': {
      msgType = 'audio';
      attachments.push(...media);
      if (msg.share) attachments.push(mapShare(msg.share, id));
      content = '';
      preview = text ? `${tr('[Âm nhạc]')} ${text}` : tr('[Âm nhạc]');
      break;
    }
    case 'raven_image':
    case 'raven_video': {
      msgType = msg.kind === 'raven_image' ? 'image' : 'video';
      const raven = msg.raven;
      const expired = !!raven?.expired || !raven?.attachment
        || (num(msg.viewExpiresAt) > 0 && num(msg.viewExpiresAt) <= now);
      const base = raven?.attachment ? mapIgAttachment(raven.attachment, id) : { type: msgType, url: '', id: `${id}_0` };
      attachments.push({
        ...base,
        type: msgType,
        ...(expired ? { url: '', previewUrl: undefined } : {}),
        viewOnce: true,
        viewMode: raven?.viewMode || 'view_once',
        ...(expired ? { expired: true } : {}),
        ...(msg.viewExpiresAt ? { viewExpiresAt: num(msg.viewExpiresAt) } : {}),
      });
      preview = KIND_LABEL[msg.kind]();
      content = text;
      break;
    }
    case 'share': {
      msgType = IG_SHARE_MSG_TYPE;
      if (msg.share) {
        attachments.push(mapShare(msg.share, id));
        shareKey = igShareDedupeKey(msg.share);
      }
      preview = text || igSharePreviewText(msg.share);
      break;
    }
    case 'admin': {
      msgType = 'system';
      if (msg.admin?.isReactionLog) skip = true;
      content = String(msg.admin?.text || text);
      preview = content;
      if (msg.admin?.links?.length) attachments.push({ type: IG_ADMIN_ATTACHMENT, links: msg.admin.links });
      break;
    }
    case 'unknown': {
      content = tr('Tin chưa hỗ trợ');
      preview = content;
      attachments.push({ type: IG_UNSUPPORTED_ATTACHMENT, typename: msg.unsupportedType || '' });
      break;
    }
    default: {
      // text, ai: plain text (+ a link preview card when Instagram made one)
      msgType = 'text';
      if (msg.share) attachments.push(mapShare(msg.share, id));
      if (!text && media.length) attachments.push(...media);
      break;
    }
  }
  if (msg.isAi) attachments.push({ type: 'ig.ai' });
  if (msg.isForwarded) attachments.push({ type: 'ig.forwarded' });
  attachments.push(...mentionAttachments(msg.mentions));

  let replyToId: string | null = null;
  let quoteData: string | null = null;
  if (msg.replyTo?.messageId) {
    replyToId = String(msg.replyTo.messageId);
    quoteData = JSON.stringify({
      msgId: replyToId,
      msg: quoted?.content ?? msg.replyTo.text ?? '',
      senderId: String(quoted?.sender_id || msg.replyTo.senderId || ''),
      msgType: quoted?.msg_type || (msg.replyTo.kind && msg.replyTo.kind !== 'text' ? msg.replyTo.kind : 'text'),
    });
  }

  const expiresAt = num(msg.expiresAt);
  return {
    msgType,
    content,
    preview: (preview || '').replace(/\s+/g, ' ').trim().slice(0, 200),
    attachments,
    replyToId,
    quoteData,
    reactions: buildIgReactions(msg.reactions),
    ttl: expiresAt > num(msg.timestamp) ? expiresAt - num(msg.timestamp) : 0,
    isEdited: num(msg.editCount) > 0,
    skip,
    shareKey,
  };
}

/** True when the attachments JSON carries real content (not empty / only flags). */
export function hasIgContent(content: string, attachmentsJson: string): boolean {
  if (String(content || '').trim()) return true;
  try {
    const list = JSON.parse(attachmentsJson || '[]');
    return Array.isArray(list) && list.some((a: any) => a && a.type !== IG_UNSUPPORTED_ATTACHMENT && (a.url || a.type === IG_SHARE_ATTACHMENT || a.viewOnce));
  } catch {
    return false;
  }
}
