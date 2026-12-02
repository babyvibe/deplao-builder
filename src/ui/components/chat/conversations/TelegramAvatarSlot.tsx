/**
 * Initials of a Telegram 1:1 chat with no avatar yet in the conversation list: the list's shared IntersectionObserver watches it,
 * and when the row comes into view telegramAvatarLoader asks main for the photo (the row then re-renders with the image).
 */
import React, { useEffect, useRef } from 'react';

function TelegramAvatarSlot({ accountId, userId, observer, children }: {
  accountId: string;
  userId: string;
  /** The list's IntersectionObserver (null until it is built, or when nothing should be asked). */
  observer: IntersectionObserver | null;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !observer) return undefined;
    observer.observe(el);
    return () => observer.unobserve(el);
  }, [observer, accountId, userId]);
  return (
    <div ref={ref} data-tg-avatar-account={accountId} data-tg-avatar-user={userId} className="flex">
      {children}
    </div>
  );
}

export default React.memo(TelegramAvatarSlot);
