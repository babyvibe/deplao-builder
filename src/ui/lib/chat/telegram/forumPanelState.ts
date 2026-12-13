/**
 * Forum panel state: Telegram can turn a group's topics off at any time. A topic
 * call then fails with CHANNEL_FORUM_MISSING (main also maps it to code
 * 'NOT_FORUM'). The panel must disappear and the group must behave like a
 * normal chat instead of showing a red error with a retry button.
 */

export interface ForumActionResultLike {
  success?: boolean;
  code?: string;
  error?: string;
}

/** True when a topic call failed because the group no longer has topics. */
export function isNotForumResult(res: ForumActionResultLike | null | undefined): boolean {
  if (!res) return false;
  if (res.code === 'NOT_FORUM') return true;
  return /CHANNEL_FORUM_MISSING/i.test(String(res.error || ''));
}

/**
 * Store patch for event:forumTopicsChanged. Topics off also restores the peer
 * type: Telegram no longer reports the group as a forum.
 */
export function forumFlagContactPatch(
  isForum: boolean,
  peerType?: string | null,
): { is_forum: number; telegram_peer_type?: 'supergroup' } {
  if (isForum) return { is_forum: 1 };
  return peerType === 'forum'
    ? { is_forum: 0, telegram_peer_type: 'supergroup' }
    : { is_forum: 0 };
}

/**
 * The open panel closes when the stored contact stops being a forum. Undefined
 * (contact not loaded / flag never checked) is not a reason to close.
 */
export function shouldCloseForumPanel(isForum: unknown): boolean {
  return isForum !== undefined && isForum !== null && Number(isForum) === 0;
}
