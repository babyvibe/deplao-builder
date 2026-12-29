/**
 * Content of the WhatsApp messages that have their own look: polls, locations, vCards, events, view-once media, messages waiting for
 * the phone, unsupported messages, and text with a forwarded label / link preview / disappearing timer / channel counters.
 * MessageBubble (messages/MessageBubbles.tsx) calls this for waBubbleKind(msg) !== null; the row draws the frame and the time.
 */
import React from 'react';
import { tr } from '../../../../shared/i18n';
import ipc from '@/lib/ipc';
import { toLocalMediaUrl } from '@/lib/media/localMedia';
import { useChatStore } from '@/store/chat/chatStore';
import { useAppStore } from '@/store/app/appStore';
import { waIpc, isWaFailure } from '@/lib/whatsapp/waIpc';
import { openChatLink } from '@/lib/chat/links/chatLinks';
import { cn } from '@/lib/cn';
import { MessageButton } from '../messages/MessageButtons';
import { BubbleTime } from '../messages/MessageTime';
import { isVideoType } from '@/lib/chat/messages/messageTypeUtils';
import WaFormattedText from './WaFormattedText';
import { openWaButtonLink } from './WaLinkWarning';
import WaPollBubble from './WaPollBubble';
import {
  getWaMedia, getWaMeta, parseWaVCard, waBubbleKind, waLocationUrl, waMediaTemplate,
  type WaMetaView,
} from './waMessageView';

const ICON = 'size-4 shrink-0';

/** Label of a disappearing-message timer. */
export function waTimerLabel(sec: number): string {
  if (sec >= 7776000) return tr('90 ngày');
  if (sec >= 604800) return tr('7 ngày');
  if (sec >= 86400) return tr('24 giờ');
  return tr('{{count}} giây', { count: sec });
}

function ForwardedLabel() {
  return (
    <p className="mb-1 flex items-center gap-1 text-11 italic opacity-70">
      <svg className="size-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="15 17 20 12 15 7" /><path d="M4 18v-2a4 4 0 014-4h12" /></svg>
      {tr('Đã chuyển tiếp')}
    </p>
  );
}

function TimerBadge({ sec }: { sec: number }) {
  return (
    <span className="inline-flex items-center gap-1 text-11 opacity-70" title={tr('Tin nhắn tự huỷ sau {{time}}', { time: waTimerLabel(sec) })}>
      <svg className="size-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="9" /><polyline points="12 7 12 12 15 14" /></svg>
      {waTimerLabel(sec)}
    </span>
  );
}

function LinkPreviewCard({ preview }: { preview: NonNullable<WaMetaView['linkPreview']> }) {
  const thumb = preview.thumbnail
    ? (/^(data:|https?:|local-media:)/i.test(preview.thumbnail) ? preview.thumbnail : (/^[A-Za-z0-9+/=]{40,}$/.test(preview.thumbnail) ? `data:image/jpeg;base64,${preview.thumbnail}` : toLocalMediaUrl(preview.thumbnail)))
    : '';
  return (
    <button type="button" onClick={(e) => { e.stopPropagation(); openChatLink(preview.url); }}
      className="mt-1.5 flex w-full min-w-0 flex-col overflow-hidden rounded-md border border-border-strong text-left hover:opacity-90">
      {thumb && <img src={thumb} alt="" className="max-h-40 w-full object-cover" loading="lazy" onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }} />}
      <span className="px-2.5 py-1.5">
        {preview.title && <span className="block truncate text-sm font-medium">{preview.title}</span>}
        {preview.description && <span className="line-clamp-2 text-xs opacity-80">{preview.description}</span>}
        <span className="block truncate text-11 opacity-60">{preview.url.replace(/^https?:\/\//i, '')}</span>
      </span>
    </button>
  );
}

function LocationCard({ meta }: { meta: WaMetaView }) {
  const loc = meta.location;
  if (!loc) return null;
  const open = (e: React.MouseEvent) => { e.stopPropagation(); ipc.shell?.openExternal(waLocationUrl(loc)); };
  return (
    <button type="button" onClick={open} className="w-64 max-w-full overflow-hidden rounded-md border border-border-strong text-left hover:opacity-90">
      {/* Static preview: a map-like tile drawn locally, no map service is contacted */}
      <span className="relative flex h-24 items-center justify-center bg-gradient-to-br from-emerald-500/20 via-sky-500/15 to-emerald-500/25">
        <svg className="size-8 text-red-500" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a7 7 0 00-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 00-7-7zm0 9.5A2.5 2.5 0 1112 6a2.5 2.5 0 010 5.5z" /></svg>
        {loc.live && <span className="absolute left-2 top-2 rounded-full bg-red-500 px-2 text-10 font-semibold text-white">{tr('Trực tiếp')}</span>}
      </span>
      <span className="block px-2.5 py-1.5">
        <span className="block truncate text-sm font-medium">{loc.name || tr('Vị trí')}</span>
        <span className="block truncate text-xs opacity-80">{loc.address || `${loc.latitude.toFixed(5)}, ${loc.longitude.toFixed(5)}`}</span>
      </span>
    </button>
  );
}

function ContactCards({ meta, fallbackName }: { meta: WaMetaView; fallbackName: string }) {
  const items = meta.contacts?.length ? meta.contacts : [{ displayName: fallbackName, vcard: '' }];
  return (
    <div className="flex w-64 max-w-full flex-col gap-1.5">
      {items.map((c, i) => {
        const card = parseWaVCard(c.vcard);
        const name = card.name || c.displayName || tr('Danh thiếp');
        return (
          <div key={i} className="flex min-w-0 items-center gap-2.5 rounded-md border border-border-strong px-2.5 py-2">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/20 text-sm font-semibold">{name.trim().charAt(0).toUpperCase() || '?'}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{name}</span>
              {card.org && <span className="block truncate text-11 opacity-70">{card.org}</span>}
              {card.phones.map((p) => <span key={p} className="block truncate text-xs opacity-80">{p}</span>)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function EventCard({ msg, meta }: { msg: any; meta: WaMetaView }) {
  const ev = meta.event || {};
  const start = Number(ev.startTime || ev.start || 0);
  return (
    <div className="w-64 max-w-full">
      <p className="flex items-center gap-1.5 text-sm font-semibold">
        <svg className={ICON} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="4" width="18" height="18" rx="2" /><line x1="16" y1="2" x2="16" y2="6" /><line x1="8" y1="2" x2="8" y2="6" /><line x1="3" y1="10" x2="21" y2="10" /></svg>
        <span className="min-w-0 break-words">{String(ev.name || msg.content || tr('Sự kiện'))}</span>
      </p>
      {start > 0 && <p className="mt-1 text-xs opacity-80">{new Date(start > 1e11 ? start : start * 1000).toLocaleString()}</p>}
      {ev.description && <p className="mt-1 whitespace-pre-wrap break-words text-xs opacity-80">{String(ev.description)}</p>}
      {ev.location?.name && <p className="mt-1 text-xs opacity-80">{String(ev.location.name)}</p>}
    </div>
  );
}

/** A message the phone has not delivered yet (cannot be decrypted): placeholder + a retry that asks the phone for recent history. */
function UndecryptableNote({ msg }: { msg: any }) {
  const [busy, setBusy] = React.useState(false);
  const retry = async () => {
    setBusy(true);
    try {
      const res = await waIpc.loadMoreHistory({ accountId: msg.owner_zalo_id, threadId: msg.thread_id, count: 20 });
      if (isWaFailure(res)) throw new Error(res.error);
      useAppStore.getState().showNotification(tr('Đã nhờ điện thoại gửi lại tin'), 'info');
    } catch (e: any) {
      useAppStore.getState().showNotification(tr('Không gửi yêu cầu được: {{v1}}', { v1: e?.message || e }), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex items-center gap-2 text-sm italic opacity-80">
      <svg className={ICON} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0110 0v4" /></svg>
      <span className="min-w-0">{tr('Đang chờ tin từ điện thoại')}</span>
      <button type="button" disabled={busy} onClick={(e) => { e.stopPropagation(); void retry(); }}
        className="chat-link not-italic font-medium text-blue-400 hover:underline disabled:opacity-60">
        {busy ? tr('Đang gửi…') : tr('Thử lại')}
      </button>
    </div>
  );
}

type WaTemplateView = NonNullable<WaMetaView['template']>;
type WaTemplateButtonView = NonNullable<WaTemplateView['buttons']>[number];

function TemplateButtonIcon({ kind }: { kind?: string }) {
  if (kind === 'url') return <svg className={ICON} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6" /><polyline points="15 3 21 3 21 9" /><line x1="10" y1="14" x2="21" y2="3" /></svg>;
  if (kind === 'call') return <svg className={ICON} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M22 16.9v3a2 2 0 01-2.2 2 19.8 19.8 0 01-8.6-3.1 19.5 19.5 0 01-6-6A19.8 19.8 0 012.1 4.2 2 2 0 014.1 2h3a2 2 0 012 1.7c.1.9.4 1.8.7 2.7a2 2 0 01-.5 2.1L8 9.8a16 16 0 006 6l1.3-1.3a2 2 0 012.1-.4c.9.3 1.8.6 2.7.7a2 2 0 011.7 2z" /></svg>;
  if (kind === 'copy') return <svg className={ICON} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" /></svg>;
  return <svg className={ICON} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="9 17 4 12 9 7" /><path d="M20 18v-2a4 4 0 00-4-4H4" /></svg>;
}

/** The bridge sends call numbers as digits only. */
const phoneLabel = (phone?: string) => (phone && /^\d+$/.test(phone) ? `+${phone}` : phone || '');

/**
 * Buttons of a business message, each its own clearly bounded button. A link asks first (WaLinkWarning: where it really goes,
 * a scam warning for unknown senders), a call button copies the number, a copy button copies the code. Quick replies and list
 * choices answer the business from the phone, so they are shown but do nothing here.
 * `detached`: drawn under a photo / video / file instead of inside a text bubble, so the buttons take the look for the chat background.
 */
function TemplateButtons({ msg, buttons, detached = false, isSelf = false }: { msg: any; buttons: WaTemplateButtonView[]; detached?: boolean; isSelf?: boolean }) {
  const press = (b: WaTemplateButtonView) => {
    if (b.kind === 'url' && b.url) { void openWaButtonLink(msg, b.url); return; }
    const value = b.kind === 'copy' ? b.code : b.kind === 'call' ? phoneLabel(b.phone) : '';
    if (!value) return;
    navigator.clipboard.writeText(value).then(
      () => useAppStore.getState().showNotification(b.kind === 'copy' ? tr('Đã sao chép mã') : tr('Đã sao chép số điện thoại'), 'success'),
      () => { /* clipboard refused: nothing to undo */ },
    );
  };
  // Under a photo the buttons lie on the chat itself, not on a bubble
  const tone = detached ? 'page' : isSelf ? 'out' : 'in';
  return (
    <div className={cn('flex flex-col gap-1.5', detached ? 'mt-1.5' : 'mt-2.5')}>
      {buttons.map((b, i) => {
        const active = (b.kind === 'url' && !!b.url) || (b.kind === 'copy' && !!b.code) || (b.kind === 'call' && !!b.phone);
        const title = b.kind === 'url' ? b.url : b.kind === 'call' ? phoneLabel(b.phone) : b.kind === 'copy' ? b.code : tr('Trả lời từ WhatsApp trên điện thoại');
        return (
          <MessageButton
            key={i}
            tone={tone}
            title={title || undefined}
            pressable={active}
            icon={<TemplateButtonIcon kind={b.kind} />}
            label={<>{b.text}{b.kind === 'call' && b.phone && <span className="ml-1.5 text-xs font-normal">{phoneLabel(b.phone)}</span>}</>}
            onPress={() => press(b)}
          />
        );
      })}
    </div>
  );
}

/** Choices of a list message, grouped by section. Picking one is only possible on the phone. */
function TemplateRows({ rows }: { rows: NonNullable<WaTemplateView['rows']> }) {
  let lastSection = '';
  return (
    <div className="mt-2 flex flex-col gap-1 border-t border-border-strong pt-1.5">
      {rows.map((r, i) => {
        const header = r.section && r.section !== lastSection ? r.section : '';
        if (r.section) lastSection = r.section;
        return (
          <React.Fragment key={i}>
            {header && <p className="mt-1 text-11 font-semibold uppercase opacity-60">{header}</p>}
            <div className="min-w-0 rounded-md bg-foreground/5 px-2.5 py-1.5">
              <p className="break-words text-sm font-medium">{r.title}</p>
              {r.description && <p className="break-words text-xs opacity-75">{r.description}</p>}
            </div>
          </React.Fragment>
        );
      })}
    </div>
  );
}

/** Footer, list rows and buttons of a business message with a photo / video / file header, drawn under the media bubble. */
export function WaMediaTemplateExtras({ msg }: { msg: any }) {
  const tpl = React.useMemo(() => waMediaTemplate(msg), [msg.channel, msg.msg_type, msg.attachments, msg.is_recalled]);
  if (!tpl) return null;
  // As wide as the photo / caption above it, never wider (w-0 min-w-full)
  return (
    <div className="mt-1 w-0 min-w-full text-sm">
      {tpl.footer && <p className="px-1 text-xs opacity-60">{tpl.footer}</p>}
      {tpl.rows?.length ? <TemplateRows rows={tpl.rows} /> : null}
      {tpl.buttons?.length ? <TemplateButtons msg={msg} buttons={tpl.buttons} detached /> : null}
      {/* The send time closes the message, after the buttons (SharedMessageContent hides the one of the media). A video gets it from the row */}
      {tpl.buttons?.length && !isVideoType(msg.msg_type) && msg.msg_type !== 'gif'
        ? <BubbleTime timestamp={msg.timestamp} className="justify-end px-1" /> : null}
    </div>
  );
}

const openedKey = (msg: any) => `wa-view-once:${msg.owner_zalo_id}:${msg.thread_id}:${msg.msg_id}`;

/** View-once photo / video / voice: blurred placeholder, opened once on this device, then it stays closed. */
function ViewOnceMedia({ msg }: { msg: any }) {
  const media = getWaMedia(msg);
  const [opened, setOpened] = React.useState(() => { try { return localStorage.getItem(openedKey(msg)) === '1'; } catch { return false; } });
  const [src, setSrc] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const isVideo = msg.msg_type === 'video' || msg.msg_type === 'gif';
  const isAudio = msg.msg_type === 'voice' || msg.msg_type === 'audio';

  const open = async () => {
    setBusy(true);
    try {
      const res = await waIpc.downloadMedia({ accountId: msg.owner_zalo_id, threadId: msg.thread_id, msgId: String(msg.msg_id) });
      if (isWaFailure(res)) throw new Error(res.error);
      setSrc(toLocalMediaUrl(res.localPath || res.path));
    } catch (e: any) {
      useAppStore.getState().showNotification(tr('Không mở được: {{v1}}', { v1: e?.message || e }), 'error');
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    setSrc('');
    setOpened(true);
    try { localStorage.setItem(openedKey(msg), '1'); } catch { /* storage full: the placeholder only stays closed for this session */ }
  };

  if (src) {
    return (
      <div className="w-64 max-w-full">
        {isAudio ? <audio src={src} controls autoPlay className="w-full" />
          : isVideo ? <video src={src} controls autoPlay className="max-h-80 w-full rounded-md" />
            : <img src={src} alt="" className="max-h-80 w-full rounded-md object-contain" />}
        <button type="button" onClick={close} className="mt-1.5 w-full rounded-md bg-foreground/10 py-1 text-xs font-medium hover:bg-foreground/20">{tr('Đóng, sẽ không mở lại được')}</button>
      </div>
    );
  }
  const thumb = !opened && media?.thumbnail && !isAudio ? (/^[A-Za-z0-9+/=]{40,}$/.test(media.thumbnail) ? `data:image/jpeg;base64,${media.thumbnail}` : '') : '';
  return (
    <button type="button" disabled={opened || busy} onClick={(e) => { e.stopPropagation(); void open(); }}
      className="relative flex h-24 w-48 items-center justify-center overflow-hidden rounded-md border border-border-strong bg-foreground/10 disabled:cursor-default">
      {thumb && <img src={thumb} alt="" className="absolute inset-0 size-full scale-110 object-cover blur-xl" />}
      <span className="relative flex items-center gap-1.5 rounded-full bg-black/50 px-3 py-1 text-xs font-medium text-white">
        <svg className="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="9" strokeDasharray="3 3" /><text x="12" y="16" textAnchor="middle" fontSize="11" fill="currentColor" stroke="none">1</text></svg>
        {opened ? tr('Đã mở') : busy ? tr('Đang tải…') : tr('Xem 1 lần')}
      </span>
    </button>
  );
}

export default function WaMessageBubble({ msg, isSelf, onMentionClick }: {
  msg: any;
  isSelf: boolean;
  onMentionClick?: (userId: string, e: React.MouseEvent) => void;
}) {
  const kind = waBubbleKind(msg);
  const meta = React.useMemo(() => getWaMeta(msg), [msg.attachments]);
  const contacts = useChatStore((s) => s.contacts[msg.owner_zalo_id]);
  if (!kind) return null;
  // Polls / unavailable rows may carry no `wa` meta item
  const m: WaMetaView = meta || { type: 'wa' };
  const edited = msg.is_edited === 1;

  let body: React.ReactNode;
  switch (kind) {
    case 'poll': body = <WaPollBubble msg={msg} isSent={isSelf} />; break;
    case 'location': body = <LocationCard meta={m} />; break;
    case 'contact': body = <ContactCards meta={m} fallbackName={String(msg.content || '')} />; break;
    case 'event': body = <EventCard msg={msg} meta={m} />; break;
    case 'unavailable': body = <UndecryptableNote msg={msg} />; break;
    case 'unsupported': body = <p className="text-sm italic opacity-80">{String(msg.content || tr('Tin nhắn này chưa xem được trong Deplao, hãy mở WhatsApp trên điện thoại'))}</p>; break;
    case 'viewOnce': body = <ViewOnceMedia msg={msg} />; break;
    default: {
      const tpl = m.template;
      const text = String(msg.content || '');
      // The stored text falls back to the title when the body is empty: show it once
      const title = tpl?.title && tpl.title.trim() !== text.trim() ? tpl.title : '';
      body = (
        <div className="whitespace-pre-wrap break-words text-sm" style={{ overflowWrap: 'break-word' }}>
          {title && <p className="mb-1 font-semibold">{title}</p>}
          <WaFormattedText text={text} mentions={m.mentions} allContacts={contacts} onMentionClick={onMentionClick} />
          {edited && <span className="ml-1 text-10 opacity-60 select-none">{tr('(đã chỉnh sửa)')}</span>}
          {tpl?.footer && <p className="mt-1 text-xs opacity-60">{tpl.footer}</p>}
          {m.linkPreview && <LinkPreviewCard preview={m.linkPreview} />}
          {tpl?.rows?.length ? <TemplateRows rows={tpl.rows} /> : null}
          {tpl?.buttons?.length ? <TemplateButtons msg={msg} buttons={tpl.buttons} isSelf={isSelf} /> : null}
        </div>
      );
    }
  }
  const nl = m.newsletter;
  return (
    <div className="min-w-0 max-w-full">
      {m.forwarded && <ForwardedLabel />}
      {body}
      {(m.expirationSec || nl) && (
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5">
          {m.expirationSec ? <TimerBadge sec={m.expirationSec} /> : null}
          {nl?.views ? <span className="text-11 opacity-70">{tr('{{count}} lượt xem', { count: nl.views })}</span> : null}
          {nl?.reactions && Object.entries(nl.reactions).map(([emoji, count]) => <span key={emoji} className="text-11 opacity-80">{emoji} {count}</span>)}
        </div>
      )}
    </div>
  );
}
