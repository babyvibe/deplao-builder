/**
 * Facebook Page template message (msg_type `fb.template`), drawn like Messenger. Card data lives in the `attachments` column
 * (shared/facebook/facebookTemplate.ts, `fbTemplateKind` picks the look):
 *  - shared reel / video: tall picture with a play mark; plays in the card (the file Facebook gave, else the file read
 *    from the video page on the first click, fb:resolveSharedVideo), "Mở trên Facebook" (Open on Facebook) in the corner;
 *  - shared post: Page name, picture in its own shape, post text cut to a few lines ("Xem thêm");
 *  - Page / bot card, link preview: picture, bold title, subtitle, buttons; several cards side by side (carousel).
 * Pictures keep their shape (stored size, else the loaded picture's size) within the limits of each look.
 *
 * Buttons: link → opens the browser; phone number → copies it; postback → sends the button label to the Page (as Messenger does in the
 * chat frame; LightSpeed has no postback command, so the Page does not receive the button's hidden payload → add "Mở trên Messenger" (Open on Messenger)).
 * In the inbox of a Page (channel facebook_page) the shop is on the other side: only the customer can press a postback button.
 */
import React, { useMemo, useState } from 'react';
import ipc from '@/lib/ipc';
import { useAppStore } from '@/store/app/appStore';
import { sendFacebookText } from '@/lib/chat/facebook/sendFacebookText';
import { isFacebookPage } from '@/lib/channels/channelHelper';
import { BubbleTime } from '../messages/MessageTime';
import { MessageButton, MessageButtonList } from '../messages/MessageButtons';
import { cn } from '@/lib/cn';
import { linkifyText } from '@/lib/chat/messages/messageParser';
import { playOnlyThis, useFacebookSharedVideo } from '@/lib/media/facebookSharedVideo';
import {
  fbImageKey,
  fbTemplateFromAttachments,
  fbTemplateHasPostback,
  fbTemplateKind,
  fbTemplateText,
  isFbUnavailableTemplate,
  messengerThreadUrl,
  type FbTemplate,
  type FbTemplateButton,
  type FbTemplateItem,
  type FbTemplateKind,
} from '../../../../shared/facebook/facebookTemplate';
import { facebookPlayableVideoUrl } from '../../../../shared/facebook/facebookVideoStream';
import { suiteChatUrl } from '../../../../shared/facebookPage/ids';
import { tr } from '../../../../shared/i18n';
import { rem } from '@/lib/app/uiScale';

function openUrl(url?: string): void {
  if (url && /^https?:\/\//i.test(url)) ipc.shell?.openExternal(url);
}

/** Loaded picture shapes (width / height) by picture: a card drawn again (thread reopened) starts at the right shape. */
const loadedRatios = new Map<string, number>();
const LOADED_RATIOS_MAX = 400;

function rememberRatio(key: string, ratio: number): void {
  if (loadedRatios.has(key)) loadedRatios.delete(key);
  else if (loadedRatios.size >= LOADED_RATIOS_MAX) {
    const oldest = loadedRatios.keys().next().value;
    if (oldest !== undefined) loadedRatios.delete(oldest);
  }
  loadedRatios.set(key, ratio);
}

/** Shape (width / height) per look: shape before the picture loads, then the picture's own shape kept within min..max. */
const SHAPES: Record<FbTemplateKind, { start: number; min: number; max: number }> = {
  video: { start: 9 / 16, min: 9 / 16, max: 1.91 },
  post: { start: 1, min: 0.8, max: 1.91 },
  card: { start: 1.91, min: 0.8, max: 1.91 },
};

/** Card width per look: reels are narrow and tall as in Messenger. */
const CARD_WIDTH: Record<FbTemplateKind, string> = { video: 'w-[13.75rem]', post: 'w-[18.75rem]', card: 'w-[18.75rem]' };

function PlayMark() {
  return (
    <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
      <span className="flex h-12 w-12 items-center justify-center rounded-full bg-black/45 ring-1 ring-white/40">
        <svg viewBox="0 0 24 24" className="ml-0.5 h-6 w-6" fill="white" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" /></svg>
      </span>
    </span>
  );
}

/** Play mark while the video file is being fetched. */
function BusyMark() {
  return (
    <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
      <span className="flex h-12 w-12 items-center justify-center rounded-full bg-black/45 ring-1 ring-white/40">
        <span className="h-6 w-6 animate-spin rounded-full border-2 border-white/30 border-t-white" aria-hidden="true" />
      </span>
    </span>
  );
}

/** Shape of a picture / player box: the loaded picture's shape, else the stored size, within the limits of the look. */
function mediaRatio(kind: FbTemplateKind, src?: string, width?: number, height?: number): number {
  const shape = SHAPES[kind];
  const loaded = src ? loadedRatios.get(fbImageKey(src) || src) : undefined;
  const known = width && height ? width / height : undefined;
  return Math.min(shape.max, Math.max(shape.min, loaded ?? known ?? shape.start));
}

function CardMedia({ src, kind, width, height, play, link, onPress, busy, pressTitle }: {
  src: string; kind: FbTemplateKind; width?: number; height?: number; play?: boolean; link?: string;
  /** Click handler instead of opening `link` (shared video: play in the card). */
  onPress?: () => void;
  /** The play mark turns into a spinner. */
  busy?: boolean;
  pressTitle?: string;
}) {
  const key = fbImageKey(src) || src;
  const [loaded, setLoaded] = useState<number | undefined>(() => loadedRatios.get(key));
  const [failed, setFailed] = useState(false);
  // A broken picture: nothing, except for a reel / video, which keeps its play mark to open the link
  if (failed && !play) return null;
  const shape = SHAPES[kind];
  const known = width && height ? width / height : undefined;
  const ratio = failed ? 16 / 9 : Math.min(shape.max, Math.max(shape.min, loaded ?? known ?? shape.start));
  const onLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const { naturalWidth, naturalHeight } = e.currentTarget;
    if (!naturalWidth || !naturalHeight) return;
    const actual = naturalWidth / naturalHeight;
    rememberRatio(key, actual);
    if (Math.abs((loaded ?? known ?? 0) - actual) > 0.01) setLoaded(actual);
  };
  const box = (
    <span className={`relative block w-full overflow-hidden ${failed ? 'bg-black/80' : 'bg-foreground/5'}`} style={{ aspectRatio: String(ratio) }}>
      {!failed && (
        <img src={src} alt="" draggable={false} loading="lazy" decoding="async" onLoad={onLoad} onError={() => setFailed(true)}
          className="absolute inset-0 h-full w-full object-cover" />
      )}
      {play && (busy ? <BusyMark /> : <PlayMark />)}
    </span>
  );
  if (onPress) {
    return (
      <button
        type="button"
        onClick={onPress}
        disabled={busy}
        title={pressTitle}
        aria-label={pressTitle}
        className="block w-full cursor-pointer hover:opacity-95 transition-opacity disabled:cursor-wait"
      >
        {box}
      </button>
    );
  }
  return link
    ? <button type="button" onClick={() => openUrl(link)} title={link} className="block w-full cursor-pointer hover:opacity-95 transition-opacity">{box}</button>
    : box;
}

/**
 * Shared reel / video whose card has no file: the first click reads the file from the Facebook video page with the
 * account's session and the card plays it. If that fails the picture shows why, a click tries again, and the corner
 * button still opens the video on Facebook.
 */
function SharedVideoMedia({ accountId, template, kind }: { accountId: string; template: FbTemplate; kind: FbTemplateKind }) {
  const link = template.url || '';
  const video = useFacebookSharedVideo(accountId, link);
  const { state } = video;
  const openButton = (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); openUrl(link); }}
      title={tr('Mở trên Facebook')}
      aria-label={tr('Mở trên Facebook')}
      className="absolute right-1.5 top-1.5 z-10 flex h-7 w-7 items-center justify-center rounded-full bg-black/45 text-white ring-1 ring-white/30 transition-colors hover:bg-black/65 press-sm"
    >
      <ButtonGlyph kind="url" />
    </button>
  );
  if (state.status === 'ready') {
    return (
      <span
        data-fb-video="playing"
        className="relative block w-full bg-black"
        style={{ aspectRatio: String(mediaRatio(kind, template.imageUrl, template.imageWidth, template.imageHeight)) }}
      >
        <video
          key={state.src}
          src={state.src}
          poster={template.imageUrl || undefined}
          controls
          autoPlay
          playsInline
          preload="auto"
          onPlay={playOnlyThis}
          onError={video.onVideoError}
          className="block h-full w-full object-contain"
        />
        {openButton}
      </span>
    );
  }
  const failed = state.status === 'failed';
  return (
    <span data-fb-video={state.status} className="relative block w-full">
      <CardMedia
        key={template.imageUrl}
        src={template.imageUrl || ''}
        kind={kind}
        width={template.imageWidth}
        height={template.imageHeight}
        play
        busy={state.status === 'loading'}
        onPress={failed ? video.retry : video.play}
        pressTitle={failed ? tr('Thử lại') : tr('Phát video')}
      />
      {failed && (
        <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-black/65 px-2 py-1.5 text-center text-11 leading-snug text-white">
          {state.error}
        </span>
      )}
      {openButton}
    </span>
  );
}

/** Long text cut to a few lines with "Xem thêm" / "Thu gọn", as Messenger does with the text of a shared post. */
function ClampedText({ text, className }: { text: string; className: string }) {
  const [open, setOpen] = useState(false);
  // About 45 characters per line in a 300 px card: past 4 lines it gets cut
  const long = text.length > 180 || text.split('\n').length > 4;
  return (
    <div className="min-w-0">
      <p className={`${className} whitespace-pre-line break-words ${long && !open ? 'line-clamp-4' : ''}`}>{text}</p>
      {long && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); setOpen(value => !value); }}
          className="mt-0.5 text-12 font-semibold text-muted-foreground hover:text-foreground hover:underline"
        >
          {open ? tr('Thu gọn') : tr('Xem thêm')}
        </button>
      )}
    </div>
  );
}

function ButtonGlyph({ kind }: { kind: FbTemplateButton['kind'] }) {
  const common = { width: rem(13), height: rem(13), viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };
  if (kind === 'url') {
    return <svg {...common}><path d="M14 4h6v6" /><path d="M10 14 20 4" /><path d="M20 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h5" /></svg>;
  }
  if (kind === 'phone') {
    return <svg {...common}><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z" /></svg>;
  }
  return <svg {...common}><path d="M9 17 4 12l5-5" /><path d="M20 18v-2a4 4 0 0 0-4-4H4" /></svg>;
}

function buttonHint(button: FbTemplateButton, isSent: boolean): string {
  if (button.kind === 'url') return button.url || button.title;
  if (button.kind === 'phone') return tr('Sao chép số {{phone}}', { phone: button.phone });
  return isSent ? tr('Chỉ người nhận bấm được nút này') : tr('Gửi “{{title}}” cho Trang', { title: button.title });
}

function ButtonList({ buttons, isSent, sending, onPress, tone, className }: {
  buttons: FbTemplateButton[]; isSent: boolean; sending: string | null; onPress: (b: FbTemplateButton) => void; tone: 'in' | 'out'; className?: string;
}) {
  return (
    <MessageButtonList className={className}>
      {buttons.map((button, index) => (
        <MessageButton
          key={`${index}_${button.title}`}
          tone={tone}
          label={button.title}
          icon={<ButtonGlyph kind={button.kind} />}
          title={buttonHint(button, isSent)}
          pressable={!(button.kind === 'postback' && isSent)}
          busy={sending === button.title}
          onPress={() => onPress(button)}
        />
      ))}
    </MessageButtonList>
  );
}

/** Page / bot card, link preview, carousel card: bold title, subtitle (long ones cut, full text on hover). */
function CardTexts({ template }: { template: Pick<FbTemplate, 'header' | 'title' | 'subtitle' | 'body' | 'footer' | 'source'> }) {
  if (!template.header && !template.title && !template.subtitle && !template.body && !template.footer && !template.source) return null;
  return (
    <div className="px-3 pt-2.5 pb-2 flex flex-col gap-0.5 select-text">
      {template.source && <p className="text-11 uppercase tracking-wide text-muted-foreground truncate">{template.source}</p>}
      {template.header && <p className="text-12 font-semibold text-muted-foreground break-words">{template.header}</p>}
      {template.title && (
        <p className="text-sm font-semibold leading-snug text-foreground whitespace-pre-line break-words line-clamp-3" title={template.title}>{template.title}</p>
      )}
      {template.subtitle && (
        <p className="text-13 leading-snug text-muted-foreground whitespace-pre-line break-words line-clamp-3" title={template.subtitle}>{template.subtitle}</p>
      )}
      {template.body && (
        // Text + button message (no title): text at the normal message size, as in Messenger
        <p className={`${template.title || template.subtitle || template.header ? 'text-13 leading-snug' : 'text-sm leading-relaxed'} text-foreground whitespace-pre-line break-words`}>
          {template.body}
        </p>
      )}
      {template.footer && <p className="text-11 text-subtle-foreground whitespace-pre-line">{template.footer}</p>}
    </div>
  );
}

/** Shared post: post text cut to a few lines; reel: the Page name. "Facebook" (subtitle) under it, small. */
function SharedTexts({ template, kind }: { template: FbTemplate; kind: 'post' | 'video' }) {
  if (!template.title && !template.subtitle && !template.body && !template.footer) return null;
  return (
    <div className="px-3 pt-2 pb-1 flex flex-col gap-0.5 select-text">
      {template.title && (kind === 'post'
        ? <ClampedText text={template.title} className="text-13 leading-snug text-foreground" />
        : <p className="text-13 font-semibold leading-snug text-foreground break-words line-clamp-2" title={template.title}>{template.title}</p>)}
      {template.subtitle && <p className="text-12 text-muted-foreground truncate" title={template.subtitle}>{template.subtitle}</p>}
      {template.body && <ClampedText text={template.body} className="text-13 leading-snug text-foreground" />}
      {template.footer && <p className="text-11 text-subtle-foreground whitespace-pre-line">{template.footer}</p>}
    </div>
  );
}

function ItemCard({ item, isSent, sending, onPress, tone }: {
  item: FbTemplateItem; isSent: boolean; sending: string | null; onPress: (b: FbTemplateButton) => void; tone: 'in' | 'out';
}) {
  return (
    <div className={`w-[13.75rem] flex-shrink-0 snap-start flex flex-col overflow-hidden rounded-xl border shadow-card ${tone === 'out' ? 'bg-bubble-out border-bubble-out-border' : 'bg-bubble-in border-bubble-in-border'}`}>
      {item.imageUrl && <CardMedia key={item.imageUrl} src={item.imageUrl} kind="card" link={item.url} />}
      <CardTexts template={{ title: item.title, subtitle: item.subtitle }} />
      <div className="flex-1" />
      {item.buttons?.length ? <ButtonList buttons={item.buttons} isSent={isSent} sending={sending} onPress={onPress} tone={tone} /> : null}
    </div>
  );
}

/** The message text when it is not the card's own text (the row keeps the card text as content when nothing was typed). */
export function typedTextOutsideCard(content: unknown, template: FbTemplate): string {
  const typed = String(content ?? '').trim();
  if (!typed || /^📎/.test(typed)) return '';
  const cardText = fbTemplateText(template);
  const norm = (value: string) => value.replace(/\s+/g, ' ').trim();
  if (!cardText || norm(cardText).includes(norm(typed))) return cardText ? '' : typed;
  return typed;
}

export default function FacebookTemplateCard({ msg, isSent }: { msg: any; isSent: boolean }) {
  const template = useMemo(() => fbTemplateFromAttachments(msg?.attachments), [msg?.attachments]);
  const [sending, setSending] = useState<string | null>(null);
  const onPage = isFacebookPage(msg?.channel);
  const inert = isSent || onPage;

  if (!template) {
    // Broken or incomplete card: still show the saved text instead of an empty bubble
    return (
      <div className={`rounded-lg px-3 py-2 border ${isSent ? 'bg-bubble-out border-bubble-out-border' : 'bg-bubble-in border-bubble-in-border'}`}>
        <p className="text-sm whitespace-pre-line break-words">{msg?.content || tr('[Tin nhắn mẫu]')}</p>
        <BubbleTime timestamp={msg?.timestamp} />
      </div>
    );
  }

  if (isFbUnavailableTemplate(template)) {
    // Facebook only sends the placeholder "File đính kèm không hiển thị" (Attachment not displayed) for messages with a Page button that the bridge did not receive
    // in full): show "cannot display yet" + open on Messenger, do not show the misleading "may have been deleted" text
    return (
      <div
        data-fb-template="unavailable"
        className={`rounded-lg px-3 py-2 border ${isSent ? 'bg-bubble-out border-bubble-out-border' : 'bg-bubble-in border-bubble-in-border'}`}
      >
        {onPage ? <span className="text-13 italic text-muted-foreground">{tr('Facebook không cho Page xem nội dung này')}</span> : <FacebookEmptyMessage msg={msg} />}
        <BubbleTime timestamp={msg?.timestamp} />
      </div>
    );
  }

  const press = (button: FbTemplateButton) => {
    if (button.kind === 'url') {
      openUrl(button.url);
      return;
    }
    if (button.kind === 'phone') {
      const phone = button.phone || '';
      navigator.clipboard?.writeText(phone)
        .then(() => useAppStore.getState().showNotification(tr('Đã sao chép số {{phone}}', { phone }), 'success'))
        .catch(() => useAppStore.getState().showNotification(tr('Số điện thoại: {{phone}}', { phone }), 'info'));
      return;
    }
    if (inert) return;
    const sent = sendFacebookText({
      accountId: String(msg.owner_zalo_id || ''),
      threadId: String(msg.thread_id || ''),
      threadType: msg.thread_type,
      text: button.title,
    });
    if (!sent) {
      useAppStore.getState().showNotification(tr('Không gửi được — hãy mở hội thoại trên Messenger'), 'error');
      return;
    }
    setSending(button.title);
    window.setTimeout(() => setSending(current => (current === button.title ? null : current)), 1500);
  };

  const kind = fbTemplateKind(template);
  const mainContent = !!(template.imageUrl || template.videoUrl || template.title || template.subtitle || template.body || template.header
    || template.footer);
  const hasMainCard = mainContent || !!template.buttons?.length;
  const tone = isSent ? 'bg-bubble-out border-bubble-out-border' : 'bg-bubble-in border-bubble-in-border';
  // What the person typed with a shared link / post / story reply: the card only draws its own texts, so it was invisible
  const typed = typedTextOutsideCard(msg?.content, template);
  const media = template.videoUrl ? (
    // Shared reel / video with its file: plays in the card (poster = the card image)
    <span className="block w-full bg-black" style={{ aspectRatio: String(mediaRatio(kind, undefined, template.imageWidth, template.imageHeight)) }}>
      <video
        src={facebookPlayableVideoUrl(template.videoUrl, String(msg?.owner_zalo_id || ''))}
        poster={template.imageUrl || undefined}
        controls
        preload="none"
        playsInline
        onPlay={playOnlyThis}
        className="block h-full w-full object-contain"
      />
    </span>
  ) : kind === 'video' && template.url && template.imageUrl && !onPage ? (
    // Shared reel / video without its file: read from the video page on the first click, then played here (a Page opens it on Facebook)
    <SharedVideoMedia key={template.url} accountId={String(msg?.owner_zalo_id || '')} template={template} kind={kind} />
  ) : template.imageUrl ? (
    <CardMedia
      key={template.imageUrl}
      src={template.imageUrl}
      kind={kind}
      width={template.imageWidth}
      height={template.imageHeight}
      play={kind === 'video'}
      link={template.url}
    />
  ) : null;

  const side = isSent ? 'out' as const : 'in' as const;
  const words = !!(template.title || template.subtitle || template.body || template.header || template.footer || template.source);
  // The send time closes the message: below the words and the buttons, at the bottom right (after the carousel when there is one)
  const carouselShown = !!template.items?.length;
  const time = <BubbleTime timestamp={msg?.timestamp} className={cn('self-end px-3 pb-2', words && !template.buttons?.length && '-mt-1')} />;
  const mainCard = hasMainCard ? (
    <div data-fb-template-kind={kind} className={`flex flex-col overflow-hidden rounded-xl ${CARD_WIDTH[kind]} max-w-full border shadow-card text-left text-foreground ${tone}`}>
      {kind === 'post' && template.header && (
        // Page that wrote the post, above the picture like on Facebook
        <button
          type="button"
          onClick={() => openUrl(template.url)}
          disabled={!template.url}
          title={template.url || template.header}
          className="px-3 pt-2.5 pb-2 text-left text-13 font-semibold leading-snug text-foreground truncate enabled:hover:underline disabled:cursor-text"
        >
          {template.header}
        </button>
      )}
      {media}
      {kind === 'card' ? (
        template.url && !template.imageUrl ? (
          <button type="button" onClick={() => openUrl(template.url)} title={template.url} className="block w-full text-left hover:bg-foreground/5 transition-colors">
            <CardTexts template={template} />
          </button>
        ) : (
          <CardTexts template={template} />
        )
      ) : (
        <SharedTexts template={template} kind={kind} />
      )}
      {template.buttons?.length ? <ButtonList buttons={template.buttons} isSent={inert} sending={sending} onPress={press} tone={side} className={words ? undefined : 'pt-2'} /> : null}
      {!carouselShown && time}
    </div>
  ) : null;

  const carousel = template.items?.length ? (
    <div className="flex gap-2 overflow-x-auto snap-x snap-mandatory pb-1 max-w-[min(100%,42.5rem)]">
      {template.items.map((item, index) => (
        <ItemCard key={`${index}_${item.title || ''}`} item={item} isSent={inert} sending={sending} onPress={press} tone={side} />
      ))}
    </div>
  ) : null;

  return (
    <div className="flex flex-col gap-1.5 max-w-full" data-fb-template="1">
      {typed && (
        <div data-fb-template-text="1" className={`rounded-lg px-3 py-2 border w-fit max-w-[18.75rem] ${tone}`}>
          <p className="text-sm whitespace-pre-line break-words">{linkifyText(typed, { detectMentions: false })}</p>
        </div>
      )}
      {/* A card that only holds buttons (product shares…) goes under its cards */}
      {mainContent ? <>{mainCard}{carousel}</> : <>{carousel}{mainCard}</>}
      {(carouselShown || !hasMainCard) && <BubbleTime timestamp={msg?.timestamp} className="self-end px-1" />}
      {fbTemplateHasPostback(template) && !inert && (
        <button
          type="button"
          onClick={() => openUrl(messengerThreadUrl(msg?.thread_id))}
          title={tr('Nút của Trang chỉ gửi đúng dữ liệu ẩn khi bấm trên Messenger; ở đây Trang nhận tên nút như một tin nhắn')}
          className="self-start px-1 text-11 text-muted-foreground hover:text-foreground hover:underline"
        >
          {tr('Mở trên Messenger')}
        </button>
      )}
    </div>
  );
}

/**
 * Message without any content: an old Messenger one (an earlier build could not read template / attachment messages), or one Facebook sends a Page
 * without telling what is in it. Says so, with the way to the chat on Facebook.
 */
export function FacebookEmptyMessage({ msg }: { msg: any }) {
  const { text, url, title, label } = isFacebookPage(msg?.channel) ? {
    text: tr('Facebook không gửi nội dung tin này.'), url: suiteChatUrl(msg.owner_zalo_id, msg.thread_id),
    title: tr('Xem hội thoại này trên Meta Business Suite'), label: tr('Mở trên Business Suite'),
  } : {
    text: tr('Tin nhắn chưa hiển thị được. '), url: messengerThreadUrl(msg?.thread_id),
    title: tr('Đồng bộ lại tin nhắn để tải nội dung, hoặc xem trên Messenger'), label: tr('Mở trên Messenger'),
  };
  return (
    <span className="text-13 italic text-muted-foreground">
      {text}{' '}
      <button type="button" className="not-italic text-primary hover:underline" title={title} onClick={(e) => { e.stopPropagation(); openUrl(url); }}>{label}</button>
    </span>
  );
}
