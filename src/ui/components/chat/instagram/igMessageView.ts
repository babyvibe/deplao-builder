/**
 * Pure helpers of the Instagram chat window: read the stored message shape (services/instagram/ingest/igMessageMap.ts), decide how a
 * message is drawn, and the real Instagram limits of the message actions. No React here (tests import it).
 */

/** Longest text Instagram accepts in one message. */
export const IG_TEXT_LIMIT = 1000;
/** The composer shows the character counter from this length on. */
export const IG_COUNTER_FROM = 900;
/** A text can be edited for 15 minutes after it was sent, at most 5 times. */
export const IG_EDIT_WINDOW_MS = 15 * 60 * 1000;
export const IG_MAX_EDITS = 5;

export type IgShareKind = 'post' | 'reel' | 'story' | 'profile' | 'link' | 'unknown';

export interface IgShareView {
  shareType: IgShareKind;
  title: string;
  subtitle: string;
  caption: string;
  headerTitle: string;
  headerSubtitle: string;
  headerIconUrl: string;
  eyebrow: string;
  targetUrl: string;
  previewUrl: string;
  width: number;
  height: number;
  unavailable: boolean;
  buttons: Array<{ title: string; url: string }>;
  /** A video behind the share (reel / story / post video): the bubble may offer to play it in the app. */
  hasVideo: boolean;
}

export interface IgViewOnceView {
  kind: 'image' | 'video';
  /** view_once | view_twice | keep_in_chat */
  viewMode: string;
  expired: boolean;
}

/** The attachments column as an array (JSON string or already parsed). */
export function parseIgAttachments(raw: unknown): any[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const findAtt = (msg: { attachments?: unknown }, type: string) => parseIgAttachments(msg?.attachments).find((a) => a && a.type === type);

export function getIgShare(msg: { attachments?: unknown }): IgShareView | null {
  const a = findAtt(msg, 'ig.share');
  if (!a) return null;
  const media: any[] = Array.isArray(a.media) ? a.media : [];
  const previewIsVideo = String(a.preview?.type || '') === 'video';
  return {
    shareType: (['post', 'reel', 'story', 'profile', 'link'].includes(a.shareType) ? a.shareType : 'unknown') as IgShareKind,
    title: String(a.title || ''),
    subtitle: String(a.subtitle || ''),
    caption: String(a.caption || ''),
    headerTitle: String(a.headerTitle || ''),
    headerSubtitle: String(a.headerSubtitle || ''),
    headerIconUrl: String(a.headerIconUrl || ''),
    eyebrow: String(a.eyebrow || ''),
    targetUrl: String(a.targetUrl || ''),
    previewUrl: String(a.previewUrl || a.url || ''),
    width: Number(a.width) || 0,
    height: Number(a.height) || 0,
    unavailable: !!a.unavailable,
    buttons: (Array.isArray(a.buttons) ? a.buttons : [])
      .filter((b: any) => b && b.url && /^https?:\/\//i.test(String(b.url)))
      .map((b: any) => ({ title: String(b.title || ''), url: String(b.url) })),
    hasVideo: previewIsVideo || media.some((m) => m && m.type === 'video') || a.shareType === 'reel',
  };
}

/** View-once / replay photo or video (raven): `viewOnce` on the first media attachment. */
export function getIgViewOnce(msg: { msg_type?: string; attachments?: unknown }): IgViewOnceView | null {
  const found = parseIgAttachments(msg?.attachments).find((a) => a && a.viewOnce);
  if (!found) return null;
  const kind = found.type === 'video' || msg?.msg_type === 'video' ? 'video' : 'image';
  return { kind, viewMode: String(found.viewMode || 'view_once'), expired: !!found.expired };
}

export function isIgForwarded(msg: { attachments?: unknown }): boolean {
  return !!findAtt(msg, 'ig.forwarded');
}

export function isIgAi(msg: { attachments?: unknown }): boolean {
  return !!findAtt(msg, 'ig.ai');
}

/** Waveform bars (0..1) of a voice message, resampled to `count` bars; null when the message has no waveform. */
export function igWaveformBars(msg: { attachments?: unknown }, count = 24): number[] | null {
  const att = parseIgAttachments(msg?.attachments).find((a) => a && Array.isArray(a.waveform) && a.waveform.length);
  if (!att) return null;
  const src: number[] = att.waveform.map((n: any) => Math.abs(Number(n)) || 0);
  const max = Math.max(...src, 1);
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const from = Math.floor((i * src.length) / count);
    const to = Math.max(from + 1, Math.floor(((i + 1) * src.length) / count));
    const slice = src.slice(from, to);
    out.push(Math.min(1, Math.max(0.1, slice.reduce((s, n) => s + n, 0) / slice.length / max)));
  }
  return out;
}

/** Kinds that have their own Instagram bubble. null = the shared path draws the message. */
export type IgBubbleKind = 'share' | 'viewOnce' | 'unsupported' | 'decorated';

export function igBubbleKind(msg: { channel?: string; msg_type?: string; attachments?: unknown; is_recalled?: unknown }): IgBubbleKind | null {
  if (!msg || msg.channel !== 'instagram') return null;
  const type = String(msg.msg_type || '');
  if (type === 'ig.share') return 'share';
  if (type === 'image' || type === 'video' || type === 'gif') {
    if (getIgViewOnce(msg)) return 'viewOnce';
  }
  if (findAtt(msg, 'ig.unsupported') && type !== 'system') return 'unsupported';
  if (type === 'text' && (isIgForwarded(msg) || isIgAi(msg))) return 'decorated';
  return null;
}

/** Own text messages can be edited for 15 minutes after they were sent, up to 5 times. */
export function canEditIgMessage(
  msg: { is_sent?: unknown; msg_type?: string; timestamp?: number | string | null; is_recalled?: unknown; is_edited?: unknown; msg_id?: unknown },
  now: number = Date.now(),
): boolean {
  if (!msg || !(msg.is_sent === 1 || msg.is_sent === true)) return false;
  if (msg.is_recalled === 1 || msg.is_recalled === true) return false;
  if (msg.msg_type && msg.msg_type !== 'text') return false;
  // A message the bridge has not confirmed yet has no real id
  if (String(msg.msg_id || '').startsWith('ig_pending_')) return false;
  if (Number(msg.is_edited) >= IG_MAX_EDITS) return false;
  const sentAt = Number(msg.timestamp) || 0;
  return sentAt > 0 && now - sentAt <= IG_EDIT_WINDOW_MS && now >= sentAt - 60_000;
}

/** Reason an edit is refused, '' when it is allowed. */
export function igEditBlockedReason(msg: Parameters<typeof canEditIgMessage>[0], now: number = Date.now()): 'time' | 'count' | 'type' | '' {
  if (canEditIgMessage(msg, now)) return '';
  if (Number(msg?.is_edited) >= IG_MAX_EDITS) return 'count';
  if (msg?.msg_type && msg.msg_type !== 'text') return 'type';
  return 'time';
}

/** The composer refuses a text over Instagram's limit before sending. */
export function isIgTextTooLong(text: string): boolean {
  return text.length > IG_TEXT_LIMIT;
}

/** Counter near the limit: shown from 900 characters, `over` once past 1000. */
export function igTextCounter(length: number): { show: boolean; remaining: number; over: boolean } {
  return { show: length >= IG_COUNTER_FROM, remaining: IG_TEXT_LIMIT - length, over: length > IG_TEXT_LIMIT };
}

/** A Messenger / Instagram message request: contacts.fb_request = 1 on an Instagram conversation. */
export function isIgMessageRequest(contact: { channel?: string; fb_request?: unknown } | null | undefined): boolean {
  return !!contact && contact.channel === 'instagram' && Number(contact.fb_request) === 1;
}
