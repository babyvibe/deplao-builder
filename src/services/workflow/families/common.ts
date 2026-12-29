/**
 * Shared pieces of the WhatsApp / Instagram / Facebook Page node families: message trigger matching, trigger flattening ($trigger.*) and
 * the target (account, chat, message) a node resolves from its config or from the trigger that started the run.
 */
import { isExcludedId, isThreadAllowed, isWithinActiveHours } from '../triggerFilters';

/** The { message: { data } } envelope of event:message, tolerant of the flat shapes used by older callers. */
function envelopeOf(data: any): { envelope: any; msg: any } {
  const envelope = data?.message || data || {};
  const msg = envelope.data || data?.data || envelope;
  return { envelope, msg };
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  const c = content as any;
  return String(c?.msg || c?.text || c?.title || '');
}

export function messageThreadId(data: any): string {
  const { envelope, msg } = envelopeOf(data);
  return String(data?.threadId || envelope.threadId || msg.idTo || msg.threadId || '').trim();
}

export function messageAccountId(data: any): string {
  return String(data?.zaloId || data?.accountId || '').trim();
}

/** Same filters as the personal Telegram / Messenger message triggers (account, chat, chat type, sender, keyword, lists, hours). */
export function matchesChannelMessage(cfg: Record<string, any>, data: any): boolean {
  const { envelope, msg } = envelopeOf(data);
  const threadId = messageThreadId(data);
  const senderId = String(msg.uidFrom || msg.fromId || msg.senderId || data?.fromId || '');
  const isSelf = !!(envelope.isSelf || msg.isSelf || data?.isSelf);
  if (cfg.accountId && String(cfg.accountId) !== messageAccountId(data)) return false;
  const wantedChat = cfg.chatId || cfg.threadId;
  if (wantedChat && String(wantedChat) !== threadId) return false;
  const isChannel = !!(msg.isChannel || data?.isChannel);
  const isGroup = !isChannel && (envelope.type === 1 || !!data?.isGroup);
  const chatType = cfg.chatType || cfg.chatScope;
  if (chatType && chatType !== 'all') {
    if ((chatType === 'user' || chatType === 'private') && (isGroup || isChannel)) return false;
    if (chatType === 'group' && !isGroup) return false;
    if (chatType === 'channel' && !isChannel) return false;
  }
  if (cfg.fromId && String(cfg.fromId) !== senderId) return false;
  if (cfg.ignoreOwn !== false && isSelf) return false;
  if (cfg.keyword) {
    const content = textOf(msg.content ?? data?.content).toLowerCase();
    const kws = String(cfg.keyword).split(',').map((s: string) => s.trim().toLowerCase()).filter(Boolean);
    const mode = cfg.keywordMode || 'contains_any';
    if (mode === 'contains_any' && !kws.some((k) => content.includes(k))) return false;
    if (mode === 'contains_all' && !kws.every((k) => content.includes(k))) return false;
    if ((mode === 'exact' || mode === 'equals') && !kws.includes(content)) return false;
    if (mode === 'starts_with' && !kws.some((k) => content.startsWith(k))) return false;
    if (mode === 'regex') {
      try { if (!new RegExp(String(cfg.keyword), 'i').test(content)) return false; } catch { return false; }
    }
  }
  if (isExcludedId(cfg.excludeSenderIds, senderId)) return false;
  if (!isThreadAllowed(cfg.includeThreadIds, cfg.excludeThreadIds, threadId)) return false;
  if (!isWithinActiveHours(cfg.activeHours, Date.now())) return false;
  return true;
}

/** $trigger.* of a message event of a channel. */
export function flattenChannelMessage(data: any, channel: string): Record<string, any> {
  const { envelope, msg } = envelopeOf(data);
  const threadId = messageThreadId(data);
  const content = textOf(msg.content ?? data?.content);
  const fromId = String(msg.uidFrom || msg.fromId || msg.senderId || data?.fromId || '');
  const isChannel = !!(msg.isChannel || data?.isChannel);
  return {
    accountId: messageAccountId(data),
    chatId: threadId,
    threadId,
    fromId,
    fromName: String(msg.dName || msg.fromName || data?.fromName || ''),
    // Message events carry no number: the engine fills it from the contact or the channel
    fromPhone: String(data?.fromPhone || msg.fromPhone || ''),
    content,
    body: content,
    preview: String(msg.preview || content),
    msgType: String(msg.msgType || msg.type || 'text'),
    messageId: String(msg.msgId || msg.messageId || data?.msgId || ''),
    replyToId: String(msg.replyToId || ''),
    isGroup: !isChannel && (envelope.type === 1 || !!data?.isGroup),
    isChannel,
    isSelf: !!(envelope.isSelf || msg.isSelf || data?.isSelf),
    channel,
    timestamp: Number(msg.ts || msg.timestamp || data?.timestamp || Date.now()),
    attachments: msg.attachments || null,
  };
}

/** Where a node acts: config first, then the trigger of the run, then the workflow's page. */
export function targetOf(cfg: Record<string, any>, ctx: any, tag: string, opts: { needChat?: boolean } = {}): { accountId: string; threadId: string } {
  const accountId = String(cfg.accountId || ctx?.trigger?.accountId || ctx?.pageId || '').trim();
  if (!accountId) throw new Error(`[${tag}] accountId required`);
  const threadId = String(cfg.threadId || cfg.chatId || ctx?.trigger?.chatId || ctx?.trigger?.threadId || '').trim();
  if (opts.needChat !== false && !threadId) throw new Error(`[${tag}] threadId required`);
  return { accountId, threadId };
}

export function messageIdOf(cfg: Record<string, any>, ctx: any, tag: string, key = 'messageId'): string {
  const id = String(cfg[key] || ctx?.trigger?.messageId || '').trim();
  if (!id) throw new Error(`[${tag}] ${key} required`);
  return id;
}

export function splitList(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : String(value ?? '').split(/[\n,;]/);
  return raw.map((v) => String(v).trim()).filter(Boolean);
}

export function requireText(value: unknown, tag: string, field = 'message'): string {
  const text = String(value ?? '');
  if (!text.trim()) throw new Error(`[${tag}] ${field} required`);
  return text;
}

export function requireFile(value: unknown, tag: string): string {
  const file = String(value ?? '').trim();
  if (!file) throw new Error(`[${tag}] filePath required`);
  return file;
}
