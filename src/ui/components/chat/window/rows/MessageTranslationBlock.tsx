/**
 * Translation under a message's text, or under the text that comes with an attachment (caption of a photo / album / video / file,
 * what was typed with a Zalo link, a Zalo formatted message: drawn by those bubbles)
 * (Cài đặt → Hội thoại → Dịch tin nhắn): after "Dịch" in the message menu, or for every
 * received message on screen when "Tự dịch tin đến" is on (lib/chat/translate/messageTranslation). While auto-translate
 * waits for the message to scroll into view, a hidden marker finds the text box to watch.
 */
import React, { useEffect, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useChatDisplayStore } from '@/store/chat/chatDisplayStore';
import {
  isTranslationShown, translateMessage, translationKey, useMessageTranslationStore, whenVisible, worthAutoTranslating,
} from '@/lib/chat/translate/messageTranslation';
import { appLocale, tr } from '../../../../../shared/i18n';

let languageNames: { locale: string; names: Intl.DisplayNames | null } | null = null;

/** "en" → "tiếng Anh" in the app language (one Intl.DisplayNames per language). */
function languageName(code: string): string {
  const locale = appLocale();
  if (!languageNames || languageNames.locale !== locale) {
    let names: Intl.DisplayNames | null = null;
    try { names = new Intl.DisplayNames([locale], { type: 'language' }); } catch { /* old engine: codes */ }
    languageNames = { locale, names };
  }
  try {
    return (code && languageNames.names?.of(code)) || code;
  } catch {
    return code;
  }
}

export function MessageTranslationBlock({ msg, text, isSent }: { msg: any; text: string; isSent: boolean }) {
  const { autoTranslate, lang } = useChatDisplayStore(useShallow(s => ({ autoTranslate: s.autoTranslate, lang: s.translateLang })));
  const key = translationKey(msg, lang);
  const t = useMessageTranslationStore(s => s.items[key]);
  const markerRef = useRef<HTMLSpanElement>(null);
  const wantsAuto = autoTranslate && !isSent && !t && !!text && worthAutoTranslating(text, lang);

  useEffect(() => {
    if (!wantsAuto) return;
    return whenVisible(markerRef.current?.parentElement, () => { void translateMessage(key, text, lang, false); });
  }, [wantsAuto, key, text, lang]);

  if (!isTranslationShown(t)) return wantsAuto ? <span ref={markerRef} hidden /> : null;

  const box = `w-full mt-1 rounded border-l-2 px-2 py-1 ${isSent ? 'border-primary bg-primary/10' : 'border-primary/60 bg-background/60'}`;
  const note = (children: React.ReactNode) => <div className={box}><span className="text-xs text-muted-foreground">{children}</span></div>;

  if (t?.status === 'loading') return note(tr('Đang dịch…'));
  if (t?.status === 'same') return note(tr('Tin đã là {{lang}}.', { lang: languageName(lang) }));
  if (t?.status === 'error') {
    const waitMin = t.reason === 'rate_limited' && t.retryAt ? Math.max(1, Math.ceil((t.retryAt - Date.now()) / 60_000)) : 0;
    return note(
      <>
        {waitMin ? tr('Google Dịch tạm chặn do dịch nhiều, thử lại sau {{min}} phút.', { min: waitMin }) : tr('Không dịch được.')}{' '}
        <button type="button" className="font-medium text-primary hover:underline" onClick={() => { void translateMessage(key, text, lang, true); }}>
          {tr('Thử lại')}
        </button>
      </>,
    );
  }
  if (t?.status !== 'done') return null;
  return (
    <div className={box}>
      <div className="mb-0.5 select-none text-[10px] text-muted-foreground">
        {t.from ? tr('Dịch từ {{lang}}', { lang: languageName(t.from) }) : tr('Bản dịch')}
      </div>
      <div className="whitespace-pre-wrap break-words">{t.text}</div>
    </div>
  );
}
