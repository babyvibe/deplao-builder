/**
 * Sender's avatar next to a message (only the last message of a run): click to open the profile; a broken image → a letter avatar + try fetching a new image
 * (once per sender / session).
 */
import { CHANNEL } from '@/lib/channels/channelHelper';
import { handleAvatarError } from '@/lib/contacts/avatarRetry';
import type { MessageRowContext, RowLocals } from './rowContext';
import { tr } from '../../../../../shared/i18n';

type SenderAvatarProps = { ctx: MessageRowContext } & Pick<RowLocals, 'msg' | 'isLastInRun' | 'displayName' | 'avatarUrl' | 'senderAvatarFallback'>;

export function SenderAvatar({ ctx, msg, isLastInRun, displayName, avatarUrl, senderAvatarFallback }: SenderAvatarProps) {
  const { activeAccountId, avatarRefreshAttempted, failedMsgAvatars, getContact, setFailedMsgAvatars, setUserProfilePopup, updateContact } = ctx;
  // Who writes a comment under a post is known by the row of that conversation, not by their own id
  const contactId = getContact(msg.sender_id)?.contact_id || msg.sender_id;
  return (
    // select-none: the picture's alt text (the sender's name) must not end up in text copied across messages
    <div className="pv-avatar w-7 h-7 flex-shrink-0 self-end mb-1 select-none">
      {isLastInRun ? (
        <button
          className="w-7 h-7 rounded-full overflow-hidden focus:outline-none hover:ring-2 hover:ring-blue-400 transition-shadow"
          title={tr('Xem thông tin: {{displayName}}', { displayName })}
          onClick={(e) => {
            e.stopPropagation();
            setUserProfilePopup({ userId: contactId, x: e.clientX, y: e.clientY });
          }}
        >
          {avatarUrl && !failedMsgAvatars.has(msg.sender_id) ? (
            <img src={avatarUrl} alt={displayName} className="w-7 h-7 rounded-full object-cover"
              onError={() => {
                setFailedMsgAvatars(prev => new Set(prev).add(msg.sender_id));
                if (activeAccountId && !avatarRefreshAttempted.current.has(msg.sender_id)) {
                  avatarRefreshAttempted.current.add(msg.sender_id);
                  const contact = getContact(msg.sender_id);
                  handleAvatarError({ ownerId: activeAccountId, contactId, channel: contact?.channel || CHANNEL.ZALO })
                    .then(newUrl => {
                      if (newUrl) {
                        updateContact(activeAccountId!, { contact_id: contactId, avatar_url: newUrl });
                        setFailedMsgAvatars(prev => { const n = new Set(prev); n.delete(msg.sender_id); return n; });
                      }
                    }).catch(() => {});
                }
              }} />
          ) : (
            senderAvatarFallback
          )}
        </button>
      ) : <div className="w-7 h-7" />}
    </div>
  );
}
