/**
 * How a comment looks as the message it also is (pure, main + renderer): its words and files, what it has beside them, its
 * reactions. The store writes the message row with it, an open conversation brings its row up to date with it.
 */
import type { FbpComment, FbpCommentFile, FbpCommentState, FbpStoredComment } from '../../models/facebookPage/comments';
import { FBP_ENTRY } from './ids';

/** Pictures, stickers, GIFs, videos. A shared link is part of the text. */
export const commentFiles = (one: FbpComment): FbpCommentFile[] => one.files.filter((f) => f.type !== 'link');

/** The text; the link of a comment that is nothing else. */
export const commentWords = (one: FbpComment): string => one.text || (commentFiles(one).length ? '' : one.files[0]?.url || '');

/** Entry of the attachments column. */
export type FbpCommentEntry = FbpCommentState & { type: typeof FBP_ENTRY.comment };

export function commentEntry({ postId, parentId, depth = 0, link, hidden, edited, privateReply }: FbpStoredComment): FbpCommentEntry {
  return {
    type: FBP_ENTRY.comment, postId, parentId, depth, link,
    ...(hidden ? { hidden } : {}), ...(edited ? { edited } : {}), ...(privateReply ? { privateReply } : {}),
  };
}

export interface CommentReactions {
  total: number;
  lastReact: string;
  lastByUser?: Record<string, string>;
  emoji: Record<string, { total: number; users: Record<string, number> }>;
}

/** Reactions with their numbers; of the people behind them Facebook names only the Page itself (`accountId`). */
export function commentReactions(accountId: string, one: FbpStoredComment): CommentReactions {
  const emoji: CommentReactions['emoji'] = {};
  for (const [name, total] of Object.entries(one.reactions ?? {})) emoji[name] = { total, users: {} };
  if (one.own) {
    const slot = (emoji[one.own] ||= { total: 1, users: {} });
    slot.users[accountId] = 1;
  }
  const names = Object.keys(emoji);
  return {
    total: names.reduce((sum, name) => sum + emoji[name].total, 0), lastReact: one.own || names[0] || '', emoji,
    ...(one.own ? { lastByUser: { [accountId]: one.own } } : {}),
  };
}
