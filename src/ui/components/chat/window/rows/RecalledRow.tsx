/**
 * Unsent / deleted message: RecalledBubble (shared with MessageBubbles), "Xem nội dung gốc" (View original content) if the app still keeps it, the right-click
 * menu only does local actions. A draw function (not a component) → keeps the same key / element tree of the row as the old version.
 */
import React from 'react';
import { RecalledBubble } from '../../messages/MessageBubbles';
import { MESSAGE_ROW_SELECTOR, messageListSelectionText } from '@/lib/chat/messages/messageSelectionCopy';
import { SenderAvatar } from './SenderAvatar';
import type { MessageRowContext, RowLocals } from './rowContext';

export function renderRecalledRow(
  ctx: MessageRowContext,
  { msg, idx, isSent, daySeparator, isLastInRun, displayName, avatarUrl, senderAvatarFallback }: Pick<RowLocals,
    'msg' | 'idx' | 'isSent' | 'daySeparator' | 'isLastInRun' | 'displayName' | 'avatarUrl' | 'senderAvatarFallback'>,
): React.ReactNode {
  const { getRowMsgIds, isSelecting, openViewer, revealedRecallIds, setContextMenu, setRevealedRecallIds, setUserProfilePopup } = ctx;
  const isRevealed = revealedRecallIds.has(msg.msg_id);
  const toggleReveal = () => setRevealedRecallIds(prev => {
    const next = new Set(prev);
    if (next.has(msg.msg_id)) next.delete(msg.msg_id);
    else next.add(msg.msg_id);
    return next;
  });

  return (
    <div key={msg.msg_id} id={`msg-${msg.msg_id}`} data-msg-ids={getRowMsgIds(msg)} className={`flex flex-col mb-0.5 ${isSent ? 'items-end' : 'items-start'}`}>
      {daySeparator}
      <div className={`flex items-end gap-2 ${isSent ? 'flex-row-reverse' : 'flex-row'}`}>
        {!isSent && (
          <SenderAvatar ctx={ctx} msg={msg} isLastInRun={isLastInRun} displayName={displayName} avatarUrl={avatarUrl}
            senderAvatarFallback={senderAvatarFallback} />
        )}
        <RecalledBubble
          msg={msg}
          isSelf={isSent}
          displayName={displayName}
          isRevealed={isRevealed}
          onToggleReveal={toggleReveal}
          onView={openViewer}
          onOpenProfile={(userId, e) => setUserProfilePopup({ userId, x: e.clientX, y: e.clientY })}
          onContextMenu={(e, previewMsg) => {
            if (isSelecting) { e.preventDefault(); return; }
            e.preventDefault();
            // Selected text: Sao chép of the menu copies it (the app shows no browser menu)
            const row = (e.currentTarget as HTMLElement).closest(MESSAGE_ROW_SELECTOR) || e.currentTarget;
            const selectionText = messageListSelectionText(row) || undefined;
            // Unsent message: local actions only (copy, save photo / file, star, delete from the app)
            setContextMenu({ x: e.clientX, y: e.clientY, msg: previewMsg, isSent, recalled: true, selectionText });
          }}
        />
      </div>
    </div>
  );
}
