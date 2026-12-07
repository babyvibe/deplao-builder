/**
 * One memoized message row. The chat window re-renders often (right-click menu, popups, the reaction bar, crossing the bottom
 * while scrolling, read marks, toasts…); every row used to redraw each time, which made those actions stutter in long
 * conversations. A row now redraws only when its own inputs change: the thread-wide inputs (`threadDeps`, built by the chat
 * window) or this row's inputs (`messageRowDeps`). `ctx` is a stable view of the latest row context (`latestRowContext`):
 * handlers created during an older render still call the current functions and read the current state.
 * Something new that a row shows must be added to one of the two lists, or the row keeps the old value until it redraws.
 */
import React from 'react';
import { outgoingMessageStatus } from '@/lib/chat/messages/messageStatus';
import { quotedMessageId, sameDeps } from '@/lib/chat/messages/rowMemo';
import { renderMessageRow, rowNeighbours } from './MessageRow';
import type { MessageRowContext } from './rowContext';

interface MessageRowItemProps {
  ctx: MessageRowContext;
  msg: any;
  idx: number;
  threadDeps: readonly unknown[];
  rowDeps: readonly unknown[];
}

function MessageRowItemView({ ctx, msg, idx }: MessageRowItemProps) {
  return <>{renderMessageRow(ctx, msg, idx)}</>;
}

// The index is not compared: older messages loaded above shift every index, but a row only draws its neighbours, which
// rowDeps compares (rows keep their element and are not redrawn; their key is stable, see messageRowKeys)
export const MessageRowItem = React.memo(MessageRowItemView, (prev, next) =>
  prev.msg === next.msg && prev.ctx === next.ctx
  && sameDeps(prev.threadDeps, next.threadDeps) && sameDeps(prev.rowDeps, next.rowDeps));

/**
 * React key per row: the message id (a repeated id gets #2, #3…). The key used to include the row index, so loading a page of
 * older messages shifted every key and React rebuilt every row of the conversation (DOM, images, videos) at once.
 */
export function messageRowKeys(msgs: readonly any[]): string[] {
  const seen = new Map<string, number>();
  return msgs.map((msg) => {
    const id = String(msg?.msg_id ?? '');
    const n = (seen.get(id) || 0) + 1;
    seen.set(id, n);
    return n === 1 ? id : `${id}#${n}`;
  });
}

/** What one row reads for ITS message besides the message itself and the thread-wide inputs (renderMessageRow + its parts). */
export function messageRowDeps(ctx: MessageRowContext, msg: any, idx: number): unknown[] {
  const id = msg.msg_id;
  const { prevMsg, nextMsg } = rowNeighbours(ctx, msg, idx);
  const quotedId = quotedMessageId(msg);
  const pollCardId = ctx.fbPollCardRows?.get(String(id));
  const deps: unknown[] = [
    prevMsg, nextMsg,
    ctx.groupedSkipIds.has(id), ctx.pollSkipIds.has(id), ctx.groupedStickerSkipIds.has(id), ctx.dayStartIds.has(id),
    // The "Tin nhắn chưa đọc" bar above this row
    ctx.unreadAnchorId === String(id),
    // ✓ / ✓✓ of my message (the conversation's read marks)
    outgoingMessageStatus(msg, msg.channel || ctx.activeContact?.channel, ctx.threadReceipt),
    ctx.failedMsgAvatars.has(msg.sender_id),
    ctx.reactionPickerMsgId === id,
    quotedId ? ctx.findMsgById(quotedId) : undefined,
    pollCardId ? ctx.findMsgById(pollCardId) : undefined,
  ];
  // Album / sticker run drawn by this row: each member message
  const album = ctx.groupedFirstMsgs[id];
  if (album) deps.push('album', ...album);
  const stickers = ctx.groupedStickerFirstMsgs[id];
  if (stickers) deps.push('stickers', ...stickers);
  return deps;
}

/**
 * Stable view of the latest row context: a property is read when it is used; a function is a stable wrapper that calls the
 * latest one (handlers of a row that did not redraw must not run an old closure with old state).
 */
export function latestRowContext(ref: { current: MessageRowContext | null }): MessageRowContext {
  const wrappers = new Map<PropertyKey, (...args: any[]) => any>();
  return new Proxy({} as MessageRowContext, {
    get(_target, key) {
      const value = (ref.current as any)?.[key];
      if (typeof value !== 'function') return value;
      let wrapper = wrappers.get(key);
      if (!wrapper) {
        wrapper = (...args: any[]) => {
          const fn = (ref.current as any)?.[key];
          return typeof fn === 'function' ? fn(...args) : undefined;
        };
        wrappers.set(key, wrapper);
      }
      return wrapper;
    },
  });
}
