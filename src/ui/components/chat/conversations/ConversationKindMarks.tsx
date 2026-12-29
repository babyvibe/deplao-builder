/**
 * What a conversation is, told at a glance. ConversationKindIcon stands right before the name, in a slightly softer foreground colour: two people for a
 * group, a bubble for comments under a post, a megaphone for a channel; a one-to-one chat has none. ConversationAdMark is "Ad"
 * on the bottom-left of the picture when the customer came from a Facebook ad; its parent is the picture's `relative` box.
 */
import React from 'react';
import { conversationKind, type ConversationKind } from '@/lib/chat/conversations/conversationKind';
import { adIdsOf, isAdChat } from '../../../../shared/chat/adChat';
import { tr, trc } from '../../../../shared/i18n';

/** Solid shapes (24 × 24, filled with the text colour): lines are too thin at this size. */
const KINDS: Record<Exclude<ConversationKind, 'person'>, { title: () => string; shape: React.ReactNode }> = {
  group: {
    title: () => tr('Nhóm'),
    shape: (
      <>
        <circle cx="8.5" cy="7.5" r="4.4" /><path d="M.3 21c.4-4.6 3.8-7.5 8.2-7.5s7.8 2.9 8.2 7.5z" />
        <path d="M15.3 11.7a4 4 0 1 0 0-8 7 7 0 0 1 0 8zM19 21h4.7c-.3-4.1-3-6.9-6.8-7.3A10.5 10.5 0 0 1 19 21z" />
      </>
    ),
  },
  comment: {
    title: () => tr('Bình luận bài viết'),
    // The two text lines are holes (evenodd), so the row's own background shows through in every state and theme
    shape: <path fillRule="evenodd" d="M5 2h14a4 4 0 0 1 4 4v7.5a4 4 0 0 1-4 4h-7L6 22.5v-5H5a4 4 0 0 1-4-4V6a4 4 0 0 1 4-4zM6.5 6.2a1.3 1.3 0 0 0 0 2.6h11a1.3 1.3 0 0 0 0-2.6zM6.5 10.7a1.3 1.3 0 0 0 0 2.6H13a1.3 1.3 0 0 0 0-2.6z" />,
  },
  channel: {
    title: () => trc('loại hội thoại', 'Kênh'),
    shape: (
      <>
        <path d="M1.5 9.5c0-1 .8-1.8 1.8-1.8H10l9.8-5.3c.9-.5 2 .1 2 1.2v16.8c0 1-1.1 1.7-2 1.2L10 16.3H3.3c-1 0-1.8-.8-1.8-1.8z" />
        <path d="M4.5 17.8h4.6l1 3.2c.2.8-.3 1.5-1.1 1.5H6.7c-.5 0-1-.4-1.1-.9z" />
      </>
    ),
  },
};

type KindContact = { contact_id?: string | null; contact_type?: string | null; telegram_peer_type?: string | null; ad_ids?: string | null };

export function ConversationKindIcon({ contact }: { contact: KindContact }) {
  const kind = conversationKind(contact);
  if (kind === 'person') return null;
  const { title, shape } = KINDS[kind];
  return (
    <span role="img" aria-label={title()} title={title()} className="inline-flex shrink-0 text-foreground/90">
      <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className="size-4">{shape}</svg>
    </span>
  );
}

export function ConversationAdMark({ contact }: { contact: KindContact }) {
  if (!isAdChat(contact)) return null;
  const ads = adIdsOf(contact.ad_ids).join(', ');
  return (
    <span
      title={ads ? tr('Từ quảng cáo {{ads}}', { ads }) : tr('Từ quảng cáo')}
      className="absolute -bottom-2.5 -left-2.5 z-10 inline-flex h-3.5 items-center rounded-full bg-orange-700 px-1 text-9 font-semibold leading-none text-white-important"
    >
      Ad
    </span>
  );
}
