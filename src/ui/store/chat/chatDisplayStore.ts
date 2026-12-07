/**
 * How conversations are shown and what this machine tells the other side (Cài đặt → Hội thoại), kept on this machine like the
 * theme and the font size:
 *  - anti-peeking: names, pictures, the latest message in the list and the messages in a chat are blurred until the pointer is
 *    over them (hooks/chat/useChatDisplay puts one attribute per option on <html>, index.css does the blur);
 *  - statuses: "đang soạn tin" (typing) and "đã xem" (seen) are not sent to Zalo / Telegram / Facebook while hidden; the
 *    conversation is still marked read inside Deplao;
 *  - message text size, drag across messages to select them, chat wallpaper, message translation.
 */
import { create } from 'zustand';
import { isLocalMediaUrl } from '../../../shared/media/localMediaUrl';

/** Built-in wallpapers (CSS backgrounds, see index.css `[data-chat-wallpaper]`); 'image' = the picture of wallpaperImage. */
export const CHAT_WALLPAPER_PRESETS = ['dots', 'grid', 'waves', 'mint', 'sunset', 'night'] as const;
export type ChatWallpaperPreset = typeof CHAT_WALLPAPER_PRESETS[number];

export const MESSAGE_SCALE_OPTIONS = [0.9, 1, 1.1, 1.25, 1.4] as const;

export interface ChatDisplayPrefs {
  /** Anti-peeking: the latest message of each conversation in the list. */
  hidePreview: boolean;
  /** Anti-peeking: the messages inside a conversation. */
  hideMessages: boolean;
  /** Anti-peeking: profile and group pictures. */
  hideAvatars: boolean;
  /** Anti-peeking: names of conversations and of people. */
  hideNames: boolean;
  /** Do not send "đang soạn tin" while typing. */
  hideTyping: boolean;
  /** Do not send "đã xem" when opening / reading a conversation. */
  hideSeen: boolean;
  /** Size of message text, 1 = as the rest of the app. */
  messageScale: number;
  /** Hold the mouse and drag across messages to select them (off: dragging selects text, as anywhere else). */
  dragSelect: boolean;
  /** '' = none, a preset name, or 'image' (wallpaperImage). */
  wallpaper: string;
  /** The picture chosen from the computer (local-media URL of the copy in the app data folder), kept to pick it again. */
  wallpaperImage: string;
  /** Translate received messages of the open conversation by themselves. */
  autoTranslate: boolean;
  /** Language messages are translated into (Google Translate code). */
  translateLang: string;
  /** The four anti-peeking options as they were before Ctrl+Shift+H turned them all off. */
  lastPrivacy: Partial<Pick<ChatDisplayPrefs, PrivacyKey>> | null;
}

export type PrivacyKey = 'hidePreview' | 'hideMessages' | 'hideAvatars' | 'hideNames';
export const PRIVACY_KEYS: PrivacyKey[] = ['hidePreview', 'hideMessages', 'hideAvatars', 'hideNames'];

export const CHAT_DISPLAY_DEFAULTS: ChatDisplayPrefs = {
  hidePreview: false,
  hideMessages: false,
  hideAvatars: false,
  hideNames: false,
  hideTyping: false,
  hideSeen: false,
  messageScale: 1,
  dragSelect: true,
  wallpaper: '',
  wallpaperImage: '',
  autoTranslate: false,
  translateLang: 'vi',
  lastPrivacy: null,
};

const STORAGE_KEY = 'chat_display_prefs';

/** Stored prefs, checked one by one (an old or hand-edited value never breaks the app). */
export function loadChatDisplayPrefs(raw?: string | null): ChatDisplayPrefs {
  let stored: Record<string, unknown> = {};
  try {
    const text = raw !== undefined ? raw : localStorage.getItem(STORAGE_KEY);
    const parsed = text ? JSON.parse(text) : {};
    if (parsed && typeof parsed === 'object') stored = parsed;
  } catch { /* defaults */ }
  const bool = (key: keyof ChatDisplayPrefs) => (typeof stored[key] === 'boolean' ? stored[key] as boolean : CHAT_DISPLAY_DEFAULTS[key] as boolean);
  const scale = Number(stored.messageScale);
  const lang = typeof stored.translateLang === 'string' && /^[a-zA-Z-]{2,10}$/.test(stored.translateLang) ? stored.translateLang : 'vi';
  const last = stored.lastPrivacy && typeof stored.lastPrivacy === 'object' ? stored.lastPrivacy as ChatDisplayPrefs['lastPrivacy'] : null;
  const image = isLocalMediaUrl(stored.wallpaperImage) && stored.wallpaperImage.length <= 2000 ? stored.wallpaperImage : '';
  const wallpaper = (CHAT_WALLPAPER_PRESETS as readonly unknown[]).includes(stored.wallpaper) || (stored.wallpaper === 'image' && image)
    ? stored.wallpaper as string : '';
  return {
    hidePreview: bool('hidePreview'),
    hideMessages: bool('hideMessages'),
    hideAvatars: bool('hideAvatars'),
    hideNames: bool('hideNames'),
    hideTyping: bool('hideTyping'),
    hideSeen: bool('hideSeen'),
    messageScale: Number.isFinite(scale) && scale >= 0.8 && scale <= 1.6 ? scale : 1,
    dragSelect: bool('dragSelect'),
    wallpaper,
    wallpaperImage: image,
    autoTranslate: bool('autoTranslate'),
    translateLang: lang,
    lastPrivacy: last,
  };
}

/** Whether any anti-peeking option is on. */
export const privacyOn = (p: Pick<ChatDisplayPrefs, PrivacyKey>) => PRIVACY_KEYS.some(k => p[k]);

/**
 * Ctrl+Shift+H: everything hidden becomes visible (remembering what was on), or the options are turned on again: the ones
 * that were on before, all four the first time.
 */
export function togglePrivacyPrefs(p: ChatDisplayPrefs): Partial<ChatDisplayPrefs> {
  if (privacyOn(p)) {
    const last = Object.fromEntries(PRIVACY_KEYS.map(k => [k, p[k]])) as Partial<Pick<ChatDisplayPrefs, PrivacyKey>>;
    return { ...Object.fromEntries(PRIVACY_KEYS.map(k => [k, false])), lastPrivacy: last };
  }
  const last = p.lastPrivacy && privacyOn({ ...CHAT_DISPLAY_DEFAULTS, ...p.lastPrivacy }) ? p.lastPrivacy : null;
  return Object.fromEntries(PRIVACY_KEYS.map(k => [k, last ? !!last[k] : true]));
}

interface ChatDisplayState extends ChatDisplayPrefs {
  setPrefs: (patch: Partial<ChatDisplayPrefs>) => void;
  togglePrivacy: () => void;
}

const persist = (prefs: ChatDisplayPrefs) => {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs)); } catch { /* storage full or off: this session only */ }
};

const prefsOf = (s: ChatDisplayState): ChatDisplayPrefs => ({
  hidePreview: s.hidePreview, hideMessages: s.hideMessages, hideAvatars: s.hideAvatars, hideNames: s.hideNames,
  hideTyping: s.hideTyping, hideSeen: s.hideSeen, messageScale: s.messageScale, dragSelect: s.dragSelect, wallpaper: s.wallpaper,
  wallpaperImage: s.wallpaperImage, autoTranslate: s.autoTranslate, translateLang: s.translateLang, lastPrivacy: s.lastPrivacy,
});

export const useChatDisplayStore = create<ChatDisplayState>((set, get) => ({
  ...loadChatDisplayPrefs(),
  setPrefs: (patch) => {
    set(patch);
    persist(prefsOf(get()));
  },
  togglePrivacy: () => {
    set(togglePrivacyPrefs(prefsOf(get())));
    persist(prefsOf(get()));
  },
}));
