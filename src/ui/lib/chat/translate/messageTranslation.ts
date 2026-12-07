/**
 * Message translation in the chat (Cài đặt → Hội thoại → Dịch tin nhắn): "Dịch" in the message menu, or every received
 * message shown in the open chat when "Tự dịch tin đến" is on. Text messages, and the text that comes with an attachment
 * (caption of a photo / album / video / file, what was typed with a Zalo link, a Zalo formatted message: lib/chat/messages/messageCaption). Main translates (chat:translate →
 * services/chat/translate/messageTranslate: Google Translate, cached, texts asked together share one request); this keeps
 * what each message shows under its text. Kept for this run of the app only.
 * When Google blocks for asking too much (rate_limited + retryAt), auto-translate pauses until then and picks up the
 * messages still on screen afterwards; a message translated from the menu shows how long to wait.
 */
import { create } from 'zustand';
import ipc from '@/lib/ipc';
import { parseContent } from '@/lib/chat/messages/messageParser';
import {
  albumCaption, photoCaption, rtfText, telegramFileCaption, videoCaption, zaloLinkText,
} from '@/lib/chat/messages/messageCaption';
import {
  isBankCardType, isCardType, isEcardType, isFileType, isLocationType, isMediaType, isRtfMsg, isStickerType, isVideoType, isVoiceType,
} from '@/lib/chat/messages/messageTypeUtils';
import { isTelegram } from '@/lib/channels/channelHelper';
import { isZinstantMsgType } from '../../../../shared/zalo/zaloZinstant';
import { FB_TEMPLATE_MSG_TYPE } from '../../../../shared/facebook/facebookTemplate';

export type MessageTranslation =
  | { status: 'loading'; manual: boolean }
  | { status: 'done'; manual: boolean; text: string; from: string }
  /** Already in the target language: shown only when asked from the menu. */
  | { status: 'same'; manual: boolean; from: string }
  /** `rate_limited`: Google blocks until `retryAt` (ms); auto-translate asks again by itself after that. */
  | { status: 'error'; manual: boolean; reason?: 'rate_limited'; retryAt?: number }
  /** Closed from the menu: auto-translate leaves it closed. */
  | { status: 'hidden'; manual: boolean };

interface TranslationState {
  items: Record<string, MessageTranslation>;
}

export const useMessageTranslationStore = create<TranslationState>(() => ({ items: {} }));

/** Translations kept at most (auto-translate over many chats); the oldest go first. */
const MAX_ITEMS = 2000;

/** Languages offered as target, by Google code, named in their own language. */
export const TRANSLATE_LANGUAGES: { code: string; name: string }[] = [
  { code: 'vi', name: 'Tiếng Việt' },
  { code: 'en', name: 'English' },
  { code: 'zh-CN', name: '中文 (简体)' },
  { code: 'zh-TW', name: '中文 (繁體)' },
  { code: 'ja', name: '日本語' },
  { code: 'ko', name: '한국어' },
  { code: 'th', name: 'ไทย' },
  { code: 'km', name: 'ខ្មែរ' },
  { code: 'lo', name: 'ລາວ' },
  { code: 'id', name: 'Bahasa Indonesia' },
  { code: 'ms', name: 'Bahasa Melayu' },
  { code: 'fr', name: 'Français' },
  { code: 'de', name: 'Deutsch' },
  { code: 'es', name: 'Español' },
  { code: 'ru', name: 'Русский' },
];

export const translateLanguageName = (code: string) => TRANSLATE_LANGUAGES.find(l => l.code === code)?.name || code;

/** Messages are told apart by account + chat + id (a Telegram msg_id repeats across chats). */
export function translationKey(msg: { owner_zalo_id?: unknown; thread_id?: unknown; msg_id?: unknown }, lang: string): string {
  return `${lang}|${String(msg.owner_zalo_id ?? '')}|${String(msg.thread_id ?? '')}|${String(msg.msg_id ?? '')}`;
}

function contentObject(content: string): any {
  if (!content.trimStart().startsWith('{')) return null;
  try {
    const parsed = JSON.parse(content);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The text a message shows that gets translated, by kind (same order as components/chat/window/rows/messageKind): a text
 * message's text; the caption of a photo / video / GIF / Telegram file; what was typed with a Zalo link; a Zalo formatted
 * message. '' for stickers, voice, contact cards, polls, locations, OA cards, a photo without a caption…
 * An album's caption sits on one of its photos: translationSource.
 */
export function translatableText(msg: { content?: unknown; msg_type?: unknown; channel?: unknown; attachments?: unknown }): string {
  const type = String(msg.msg_type ?? '');
  const content = typeof msg.content === 'string' ? msg.content : String(msg.content ?? '');
  const channel = typeof msg.channel === 'string' ? msg.channel : undefined;
  // String or parsed list, passed on as is (like messageKind): the type checks read both
  const attachments = (msg.attachments ?? undefined) as string | undefined;
  if (isCardType(type, content)) {
    const parsed = contentObject(content);
    const action = String(parsed?.action || '');
    return action === 'recommened.link' || action === 'recommended.link' ? zaloLinkText(parsed) : '';
  }
  if (isEcardType(type) || isStickerType(type)) return '';
  if (isRtfMsg(type, content)) return rtfText(msg).trim();
  if (type === 'group.poll' || type === 'telegram.poll' || type === 'fb.poll' || (type === 'poll' && isTelegram(channel))) return '';
  if (isVideoType(type) || type === 'gif') return videoCaption(msg).trim();
  if (isVoiceType(type) || isBankCardType(type, content) || isLocationType(type)) return '';
  if (type === FB_TEMPLATE_MSG_TYPE || isZinstantMsgType(type, content)) return '';
  if (isMediaType(type, content, attachments)) return photoCaption(msg);
  if (isFileType(type, content, attachments)) return telegramFileCaption(msg);
  return parseContent(content, type, channel ?? null).trim();
}

/**
 * The message whose text gets translated, and that text; null when there is nothing to translate. `albumMsgs`: every message of
 * the album when `msg` starts one (its caption sits on one of the photos, the one the album draws it from).
 */
export function translationSource(msg: any, albumMsgs?: readonly any[] | null): { msg: any; text: string } | null {
  if (albumMsgs && albumMsgs.length > 1) return albumCaption(albumMsgs);
  const text = msg ? translatableText(msg) : '';
  return text ? { msg, text } : null;
}

const VIETNAMESE_RE = /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i;

/**
 * Worth asking Google for auto-translate: some letters besides links, and not obviously in the target language already
 * (Vietnamese letters while translating into Vietnamese), so a Vietnamese chat does not send every message.
 */
export function worthAutoTranslating(text: string, lang: string): boolean {
  const plain = String(text || '').replace(/https?:\/\/\S+/g, ' ');
  if (!/\p{L}{2,}/u.test(plain)) return false;
  if (lang === 'vi' && VIETNAMESE_RE.test(plain)) return false;
  return true;
}

function setItem(key: string, value: MessageTranslation | null): void {
  useMessageTranslationStore.setState(s => {
    const items = { ...s.items };
    delete items[key];
    if (value) items[key] = value; // re-inserted last: the newest stay when trimming
    const keys = Object.keys(items);
    for (let i = 0; i < keys.length - MAX_ITEMS; i++) delete items[keys[i]];
    return { items };
  });
}

/**
 * Whether a message shows its translation block: a translation always; "Đang dịch…", "already in that language" and
 * errors only when asked from the menu (auto-translate stays quiet about them).
 */
export function isTranslationShown(t: MessageTranslation | undefined): boolean {
  if (!t) return false;
  if (t.status === 'done') return true;
  if (t.status === 'hidden') return false;
  return t.manual;
}

/** Google blocks auto-translate until then (ms); 0 = free to ask. */
let autoPausedUntil = 0;
let resumeTimer: ReturnType<typeof setTimeout> | null = null;

/** After the block: forget the auto-translations it stopped, so the messages still on screen ask again (one request). */
function resumeAutoTranslateLater(): void {
  if (resumeTimer) return;
  resumeTimer = setTimeout(() => {
    resumeTimer = null;
    if (Date.now() < autoPausedUntil) {
      resumeAutoTranslateLater(); // the block grew meanwhile
      return;
    }
    useMessageTranslationStore.setState(s => {
      const items = { ...s.items };
      for (const [key, t] of Object.entries(items)) {
        if (t.status === 'error' && !t.manual && t.reason === 'rate_limited') delete items[key];
      }
      return { items };
    });
  }, Math.max(1000, autoPausedUntil - Date.now() + 1000));
}

/** Tests: forget every translation and any pause. */
export function resetMessageTranslations(): void {
  useMessageTranslationStore.setState({ items: {} });
  autoPausedUntil = 0;
  if (resumeTimer) clearTimeout(resumeTimer);
  resumeTimer = null;
}

function blocked(manual: boolean, retryAt: number | undefined): MessageTranslation {
  autoPausedUntil = Math.max(autoPausedUntil, retryAt || Date.now() + 60_000);
  resumeAutoTranslateLater();
  return { status: 'error', manual, reason: 'rate_limited', retryAt: autoPausedUntil };
}

/** Asks main for the translation of one message; a message already translated, in progress or closed is not asked again. */
export async function translateMessage(key: string, text: string, lang: string, manual: boolean): Promise<void> {
  const current = useMessageTranslationStore.getState().items[key];
  if (current && current.status !== 'error') return;
  if (!text || !ipc.chat?.translate) return;
  if (!manual && Date.now() < autoPausedUntil) {
    setItem(key, blocked(false, autoPausedUntil)); // no request while Google blocks
    return;
  }
  setItem(key, { status: 'loading', manual });
  let next: MessageTranslation;
  try {
    const res = await ipc.chat.translate({ text, to: lang, manual });
    if (!res?.success) next = res?.error === 'rate_limited' ? blocked(manual, res.retryAt) : { status: 'error', manual };
    else if (res.same) next = { status: 'same', manual, from: res.from || lang };
    else next = { status: 'done', manual, text: String(res.text || ''), from: res.from || '' };
  } catch {
    next = { status: 'error', manual };
  }
  const now = useMessageTranslationStore.getState().items[key];
  if (now?.status !== 'loading') return; // closed meanwhile ("Ẩn bản dịch" while loading): stays closed
  setItem(key, { ...next, manual: now.manual } as MessageTranslation); // "Dịch" pressed while auto-translate was loading
}

/** "Dịch" / "Ẩn bản dịch" of the message menu (`albumMsgs`: see translationSource). */
export function toggleMessageTranslation(msg: any, lang: string, albumMsgs?: readonly any[] | null): void {
  const source = translationSource(msg, albumMsgs);
  if (!source) return;
  const key = translationKey(source.msg, lang);
  const current = useMessageTranslationStore.getState().items[key];
  if (isTranslationShown(current)) {
    setItem(key, { status: 'hidden', manual: true });
    return;
  }
  if (current && (current.status === 'loading' || current.status === 'same')) {
    setItem(key, { ...current, manual: true });
    return;
  }
  if (current) setItem(key, null); // closed or failed: ask again (main answers from its cache)
  void translateMessage(key, source.text, lang, true);
}

// ── Auto-translate: one IntersectionObserver for every message waiting to be seen ─────────────────────────
/** A message must stay on screen this long: scrolling past messages does not translate them. */
export const VISIBLE_DWELL_MS = 400;
const visibleCallbacks = new Map<Element, () => void>();
const dwellTimers = new Map<Element, ReturnType<typeof setTimeout>>();
let observer: IntersectionObserver | null = null;

function stopDwell(el: Element): void {
  const t = dwellTimers.get(el);
  if (t) clearTimeout(t);
  dwellTimers.delete(el);
}

/** Runs `cb` once, when `el` has stayed on screen for VISIBLE_DWELL_MS. Returns a cleanup. */
export function whenVisible(el: Element | null | undefined, cb: () => void): () => void {
  if (!el) return () => {};
  if (typeof IntersectionObserver === 'undefined') {
    cb();
    return () => {};
  }
  if (!observer) {
    observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const target = entry.target;
        if (!entry.isIntersecting) {
          stopDwell(target);
          continue;
        }
        if (dwellTimers.has(target)) continue;
        dwellTimers.set(target, setTimeout(() => {
          dwellTimers.delete(target);
          const run = visibleCallbacks.get(target);
          visibleCallbacks.delete(target);
          observer?.unobserve(target);
          run?.();
        }, VISIBLE_DWELL_MS));
      }
    });
  }
  visibleCallbacks.set(el, cb);
  observer.observe(el);
  return () => {
    stopDwell(el);
    visibleCallbacks.delete(el);
    observer?.unobserve(el);
  };
}
