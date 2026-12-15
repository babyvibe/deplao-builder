/**
 * Marks before a conversation name: the yellow star of My Documents, the orange pushpin of a pin kept only in Deplao and
 * the blue pushpin of a pin made on the chat app itself. The row menu uses the same two pushpins.
 */
import React from 'react';
import { PushPinIcon, StarIcon } from '@/components/common/icons';
import { isFacebook, isInstagram, isTelegram, isWhatsApp } from '@/lib/channels/channelHelper';
import { tr } from '../../../../shared/i18n';

export interface ConversationPinMarkState {
  /** Pinned on the chat app itself (Zalo, Telegram, WhatsApp, Instagram). */
  platform: boolean;
  /** Pinned only in Deplao. */
  inApp: boolean;
}

/**
 * WhatsApp and Instagram write the pins made on the phone into the local pin table, and the row menu's pin item sends
 * them back, so for those two channels a local pin is the platform's pin. Zalo and Telegram keep the two apart.
 */
export function conversationPinMarks(channel: string | undefined, platformPinned: boolean, localPinned: boolean): ConversationPinMarkState {
  if (isWhatsApp(channel) || isInstagram(channel)) return { platform: localPinned, inApp: false };
  return { platform: platformPinned, inApp: localPinned };
}

/** Chat app named in the "Ghim trên …" hint. */
export function pinPlatformName(channel: string | undefined): string {
  if (isTelegram(channel)) return 'Telegram';
  if (isWhatsApp(channel)) return 'WhatsApp';
  if (isInstagram(channel)) return 'Instagram';
  if (isFacebook(channel)) return 'Messenger';
  return 'Zalo';
}

/** Orange pushpin: pinned only in Deplao. */
export function InAppPinIcon({ className = 'size-4' }: { className?: string }) {
  return <PushPinIcon className={`${className} text-orange-400 fill-orange-400/20`} />;
}

/** Blue pushpin: pinned on the chat app itself. */
export function PlatformPinIcon({ className = 'size-4' }: { className?: string }) {
  return <PushPinIcon className={`${className} text-blue-400 fill-blue-400/20`} />;
}

function Mark({ label, children }: { label: string; children: React.ReactNode }) {
  return <span role="img" aria-label={label} title={label} className="inline-flex shrink-0">{children}</span>;
}

export function ConversationPinMarks({ channel, platformPinned, localPinned }: { channel?: string; platformPinned: boolean; localPinned: boolean }) {
  const marks = conversationPinMarks(channel, platformPinned, localPinned);
  return (
    <>
      {marks.inApp && <Mark label={tr('Ghim trong app')}><InAppPinIcon /></Mark>}
      {marks.platform && <Mark label={tr('Ghim trên {{channel}}', { channel: pinPlatformName(channel) })}><PlatformPinIcon /></Mark>}
    </>
  );
}

/** My Documents always sits at the top of the list. */
export function MyDocumentsStar() {
  const label = tr('My Documents luôn ở đầu (như Zalo)');
  return <Mark label={label}><StarIcon className="size-4 text-warning fill-current" /></Mark>;
}
