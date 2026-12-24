/**
 * Sent time shown in a message, shared by all message types for consistency.
 *  - BubbleTime: small time line at the bottom of a bubble / caption / card (file, link, contact card…).
 *  - MediaTimeBadge: time floating at the bottom right of images/album/video/sticker WITHOUT a caption
 *    (placed in a `relative` element).
 *  - TextWithInlineTime: text + time at the bottom right, on the last text line if there is room (as in Telegram).
 * Own messages: a status tick next to the time (✓ sent, ✓✓ received, ✓✓ in accent color = seen), from the MessageStatusContext that
 * ChatWindow provides for each message (lib/chat/messages/messageStatus.ts). Hover over the time: full date and time (as in Telegram).
 * Messages an AI agent sent through MCP: "AI gửi" before the time (MessageAgentContext).
 */
import React from 'react';
import { outgoingStatusLabel, type OutgoingStatus } from '@/lib/chat/messages/messageStatus';
import { ZALO_TTL_EXPIRED_LABEL, isZaloTtlExpired, zaloAutoDeleteLabel, zaloTtlExpiresAt } from '../../../../shared/zalo/zaloAutoDelete';
import { disappearingLabel } from '../../../../shared/facebook/facebookDisappearing';
import { tr, dateTimeFormat } from '../../../../shared/i18n';

/** Status of MY sent message being drawn (ChatWindow provides it per message); null = no tick drawn (received messages / channel does not support it). */
export const MessageStatusContext = React.createContext<OutgoingStatus | null>(null);

/** Zalo self-delete timer for the message being drawn (ms, ZL-05); 0 = none. Deplao does not delete messages by TTL, it only shows the clock. */
export const MessageTtlContext = React.createContext<number>(0);

/** Channel of the message being drawn: the clock names the platform that deletes it ('facebook' = Messenger, otherwise Zalo). */
export const MessageTtlChannelContext = React.createContext<string>('');

/**
 * The message row draws the send time itself, on the last line of the frame (Telegram reaction chips): the content's own time
 * (photo badge, caption, file / card time line) is not drawn, so it does not show twice.
 */
export const MessageTimeElsewhereContext = React.createContext<boolean>(false);

/** Name of the AI agent connection (MCP) that sent the message being drawn; '' = a person, a workflow or Deplao itself sent it. */
export const MessageAgentContext = React.createContext<string>('');

const MAX_TIMER_MS = 2_147_000_000;

/** Whether the message is past its Zalo self-delete time (sent time + ttl); updates itself when due while the conversation is open. */
export function useZaloTtlExpired(sentAt?: number | string | null, ttl?: number | null): boolean {
  const expiresAt = zaloTtlExpiresAt(sentAt, ttl);
  const [expired, setExpired] = React.useState(() => isZaloTtlExpired(sentAt, ttl));
  React.useEffect(() => {
    const left = expiresAt ? expiresAt - Date.now() : 0;
    setExpired(expiresAt > 0 && left <= 0);
    if (!expiresAt || left <= 0 || left > MAX_TIMER_MS) return;
    const timer = window.setTimeout(() => setExpired(true), left);
    return () => window.clearTimeout(timer);
  }, [expiresAt]);
  return expired;
}

/**
 * Small clock next to the sent time when the message has a Zalo self-delete timer; once expired → a crossed-out clock with "Đã tự xoá trên Zalo" (Deleted on Zalo)
 * (Deplao still keeps the content, FR-ZL05.6). `sentAt` = sent time (ms).
 */
export function TtlMark({ ttl, sentAt, className = '' }: { ttl?: number | null; sentAt?: number | string | null; className?: string }) {
  const value = Number(ttl) || 0;
  const expired = useZaloTtlExpired(sentAt, value);
  const messenger = React.useContext(MessageTtlChannelContext) === 'facebook';
  if (value <= 0) return null;
  const label = messenger
    ? (expired
      ? tr('Đã tự xóa trên Messenger (sau {{v1}}). Deplao vẫn giữ tin này trên máy này', { v1: disappearingLabel(value) })
      : tr('Messenger tự xóa tin này sau {{v1}}. Deplao vẫn giữ trên máy này', { v1: disappearingLabel(value) }))
    : expired
      ? tr('{{ZALO_TTL_EXPIRED_LABEL}} (sau {{v1}}) — Deplao vẫn giữ tin này trên máy', { ZALO_TTL_EXPIRED_LABEL, v1: zaloAutoDeleteLabel(value) })
      : tr('Zalo tự xoá tin này sau {{v1}} — Deplao vẫn giữ trên máy này', { v1: zaloAutoDeleteLabel(value) });
  return (
    <svg viewBox="0 0 12 12" width="0.625rem" height="0.625rem" aria-label={label} className={`inline-block flex-shrink-0 ${className}`}
      fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round">
      <title>{label}</title>
      <circle cx="6" cy="6.6" r="4.4" />
      <path d="M6 4.4v2.4l1.4.9M4.6 1.2h2.8" />
      {expired && <path d="M1.4 2.2l9.2 9" />}
    </svg>
  );
}

/** "(đã tự xoá trên Zalo)" (deleted on Zalo) after the text of a message past its self-delete time, like "(đã chỉnh sửa)" (edited). */
export function TtlExpiredNote({ ttl, sentAt }: { ttl?: number | null; sentAt?: number | string | null }) {
  const expired = useZaloTtlExpired(sentAt, ttl);
  const messenger = React.useContext(MessageTtlChannelContext) === 'facebook';
  if (!expired) return null;
  if (messenger) {
    return (
      <span className="ml-1 text-10 opacity-60 select-none font-normal"
        title={tr('Messenger đã xóa tin này theo hẹn tự hủy; Deplao vẫn giữ trên máy này')}>
        ({tr('đã tự xóa trên Messenger')})
      </span>
    );
  }
  return (
    <span className="ml-1 text-10 opacity-60 select-none font-normal"
      title={tr('Zalo đã xoá tin này trên điện thoại và Zalo PC theo hẹn tự xoá; Deplao vẫn giữ trên máy này')}>
      ({ZALO_TTL_EXPIRED_LABEL.charAt(0).toLowerCase() + ZALO_TTL_EXPIRED_LABEL.slice(1)})
    </span>
  );
}

/** Space reserved at the end of the text line for the time floating in the corner (room for the ✓ tick and the self-delete clock). */
export function inlineTimeSpacerClass(hasStatus: boolean, ttl?: number | null): string {
  const timer = (Number(ttl) || 0) > 0;
  if (hasStatus) return timer ? 'w-[4rem]' : 'w-[3.25rem]';
  return timer ? 'w-12' : 'w-9';
}

/** "AI gửi" before the send time ("AI gửi 15:50") of a message an AI agent sent; the tooltip names the agent's connection. */
export function AgentMark() {
  const agent = React.useContext(MessageAgentContext);
  if (!agent) return null;
  return (
    <span className="mr-0.5 whitespace-nowrap" title={tr('AI gửi qua kết nối “{{name}}”', { name: agent })}>{tr('AI gửi')}</span>
  );
}

/**
 * The space itself: `widthClass` (inlineTimeSpacerClass) for the time, plus the words "AI gửi" when an agent sent the message (an
 * invisible copy of them: their width depends on the language).
 */
export function InlineTimeSpacer({ widthClass, className = '' }: { widthClass: string; className?: string }) {
  const agent = React.useContext(MessageAgentContext);
  const box = `inline-block ${className ? `${className} ` : ''}`;
  if (!agent) return <span aria-hidden="true" className={`${box}${widthClass} select-none`} />;
  return (
    <span aria-hidden="true" className={`${box}whitespace-nowrap text-11 leading-none select-none`}>
      <span className="invisible mr-1">{tr('AI gửi')}</span>
      <span className={`inline-block ${widthClass}`} />
    </span>
  );
}

export function formatBubbleTime(timestamp?: number | string | null): string {
  const n = Number(timestamp);
  if (!n || !Number.isFinite(n) || Math.abs(n) > MAX_DATE_MS) return '';
  // 24-hour in every language: the space kept for the time at the end of the last text line (inlineTimeSpacerClass)
  // fits "15:50", a 12-hour "03:50 PM" would overlap the text. Cached formatter: every message row formats its time.
  return dateTimeFormat(BUBBLE_TIME).format(n);
}
/** Largest time a Date can hold (a bigger number is an invalid date, which Intl cannot format). */
const MAX_DATE_MS = 8.64e15;
const BUBBLE_TIME: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
const FULL_DATE_TIME: Intl.DateTimeFormatOptions = {
  weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
};

/** Full date and time for the tooltip when hovering over the sent time (e.g. "Thứ Ba, 20 tháng 10, 2026 lúc 11:11:27" (Tuesday, 20 October 2026, 11:11:27)). */
export function formatFullDateTime(timestamp?: number | string | null): string {
  const n = Number(timestamp);
  if (!n || !Number.isFinite(n) || Math.abs(n) > MAX_DATE_MS) return '';
  return dateTimeFormat(FULL_DATE_TIME).format(n);
}

/**
 * Status tick on sent messages: clock (sending), red ! (error), ✓ (sent), ✓✓ (received), accent-colored ✓✓ (seen).
 * `mono`: on an image background (the time badge): keeps the badge's text color, does not change the "seen" color.
 */
export function StatusTicks({ status, mono = false, className = '' }: {
  status: OutgoingStatus | null | undefined; mono?: boolean; className?: string;
}) {
  if (!status) return null;
  const label = outgoingStatusLabel(status);
  if (status === 'sending') {
    return (
      <svg viewBox="0 0 12 12" width="0.6875rem" height="0.6875rem" aria-label={label} className={`inline-block flex-shrink-0 ${className}`}
        fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
        <title>{label}</title>
        <circle cx="6" cy="6" r="4.8" />
        <path d="M6 3.4V6l1.8 1.2" />
      </svg>
    );
  }
  if (status === 'failed') {
    return (
      <svg viewBox="0 0 12 12" width="0.6875rem" height="0.6875rem" aria-label={label} className={`inline-block flex-shrink-0 text-destructive ${className}`}
        fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
        <title>{label}</title>
        <circle cx="6" cy="6" r="4.8" />
        <path d="M6 3.4v3M6 8.4v.1" />
      </svg>
    );
  }
  const double = status === 'delivered' || status === 'read';
  return (
    <svg viewBox="0 0 16 11" width="1rem" height="0.6875rem" aria-label={label}
      className={`inline-block flex-shrink-0 ${status === 'read' && !mono ? 'chat-tick-read' : ''} ${className}`}
      fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <title>{label}</title>
      {double ? (
        <>
          <path d="M1.5 5.8l2.9 2.9 5.6-6.6" />
          <path d="M6.9 8.7l5.6-6.6" />
        </>
      ) : (
        <path d="M3.5 5.8l2.9 2.9 5.6-6.6" />
      )}
    </svg>
  );
}

export function BubbleTime({ timestamp, className = '' }: { timestamp?: number | string | null; className?: string }) {
  const status = React.useContext(MessageStatusContext);
  const ttl = React.useContext(MessageTtlContext);
  const elsewhere = React.useContext(MessageTimeElsewhereContext);
  const t = formatBubbleTime(timestamp);
  if (!t || elsewhere) return null;
  return (
    <div className={`mt-1 flex items-center gap-0.5 text-11 leading-none text-subtle-foreground select-none cursor-default ${className}`}
      title={formatFullDateTime(timestamp)}>
      <AgentMark />
      <TtlMark ttl={ttl} sentAt={timestamp} />
      {t}
      <StatusTicks status={status} />
    </div>
  );
}

/**
 * Text (caption) + sent time at the bottom right, on the last text line if there is room (as in Telegram; same style as text messages in
 * ChatWindow): space at the end of the line reserves room, the time floats in the corner. `children` must be inline content (TextWithMentions).
 */
export function TextWithInlineTime({ timestamp, children, className = '' }: {
  timestamp?: number | string | null; children: React.ReactNode; className?: string;
}) {
  const status = React.useContext(MessageStatusContext);
  const ttl = React.useContext(MessageTtlContext);
  const elsewhere = React.useContext(MessageTimeElsewhereContext);
  const t = elsewhere ? '' : formatBubbleTime(timestamp);
  return (
    <div className={`relative ${className}`}>
      {children}
      {t && <InlineTimeSpacer widthClass={inlineTimeSpacerClass(!!status, ttl)} />}
      {t && (
        <span className="absolute -bottom-0.5 right-0 inline-flex items-center gap-0.5 text-11 leading-none text-subtle-foreground select-none cursor-default"
          title={formatFullDateTime(timestamp)}>
          <AgentMark />
          <TtlMark ttl={ttl} sentAt={timestamp} />
          {t}
          <StatusTicks status={status} />
        </span>
      )}
    </div>
  );
}

export function MediaTimeBadge({ timestamp, className = '' }: { timestamp?: number | string | null; className?: string }) {
  const status = React.useContext(MessageStatusContext);
  const ttl = React.useContext(MessageTtlContext);
  const elsewhere = React.useContext(MessageTimeElsewhereContext);
  const t = formatBubbleTime(timestamp);
  if (!t || elsewhere) return null;
  return (
    <span
      className={`pointer-events-none absolute bottom-1.5 right-1.5 z-[1] inline-flex items-center gap-0.5 rounded-full bg-black/45 px-1.5 py-[0.1875rem] text-11 leading-none text-white select-none ${className}`}
    >
      <AgentMark />
      <TtlMark ttl={ttl} sentAt={timestamp} />
      {t}
      <StatusTicks status={status} mono />
    </span>
  );
}
