/**
 * The messages of the small window "Nhắn tin nhanh": the newest ones of a conversation, drawn with the shared bubbles. A message of ours that
 * did not go out says why, with "Gửi lại" under it. Memoized: typing in the window must not draw every bubble again.
 */
import { memo, type RefObject } from 'react';
import { isFacebookPage } from '@/lib/channels/channelHelper';
import { formatDaySeparator } from '@/lib/chat/messages/messageParser';
import { canSendAgain, sendProblem, sendQuickChatMessageAgain } from '@/lib/chat/send/quickChatSend';
import { cn } from '@/lib/cn';
import { useAppStore } from '@/store/app/appStore';
import { useChatStore, type MessageItem } from '@/store/chat/chatStore';
import { FB_TEMPLATE_MSG_TYPE } from '../../../../shared/facebook/facebookTemplate';
import { noticeWords } from '../../../../shared/facebookPage/messageSource';
import { tr } from '../../../../shared/i18n';
import FacebookTemplateCard from '../facebook/FacebookTemplateCard';
import ChatHistoryList from '../messages/ChatHistoryList';
import { formatBubbleTime } from '../messages/MessageTime';
import SharedMessageContent from '../messages/SharedMessageContent';

/** The time stands above a message that came this long after the one before it. */
const PAUSE_MS = 5 * 60_000;

/** "15:42" for today, else with the day in front of it, both as the chat frame writes them. */
function timeOf(ts: number): string {
  if (!ts) return '';
  const today = new Date(ts).toDateString() === new Date().toDateString();
  return `${today ? '' : `${formatDaySeparator(ts)} · `}${formatBubbleTime(ts)}`;
}

interface Props {
  accountId: string;
  channel: string;
  threadId: string;
  isGroup: boolean;
  /** Of the person or the group. */
  name: string;
  /** Old → new. */
  messages: MessageItem[];
  /** A picture was pressed. */
  onView: (url: string) => void;
  bottomRef: RefObject<HTMLDivElement>;
}

export const QuickChatMessages = memo(function QuickChatMessages({ accountId, channel, threadId, isGroup, name, messages, onView, bottomRef }: Props) {
  const contacts = useChatStore((s) => (isGroup ? s.contacts[accountId] : undefined));
  const members = useAppStore((s) => (isGroup ? s.groupInfoCache?.[accountId]?.[threadId]?.members : undefined));
  const senderName = (id: string): string => {
    const known = contacts?.find((c) => c.contact_id === id);
    return known?.alias || known?.display_name || members?.find((member) => member.userId === id)?.displayName || id;
  };

  return (
    <ChatHistoryList
      items={messages}
      bottomRef={bottomRef}
      renderItem={(msg, index) => {
        // Facebook: the account id in the app differs from the sender id
        const mine = msg.is_sent === 1 || msg.sender_id === accountId;
        const problem = mine ? sendProblem(msg) : '';
        const onItsWay = mine && (msg.send_status === 'pending' || msg.send_status === 'sending');
        const isNotice = msg.msg_type === 'system' && isFacebookPage(channel);
        return (
          <div key={msg.msg_id}>
            {(index === 0 || msg.timestamp - messages[index - 1].timestamp > PAUSE_MS) && (
              <div className="py-1 text-center text-11 text-muted-foreground">{timeOf(msg.timestamp)}</div>
            )}
            {/* Blurred by "Ẩn tin nhắn trong cuộc trò chuyện", like the bubbles of the chat frame; a notice line is not, there neither */}
            <div className={cn(msg.msg_type !== 'system' && 'pv-message', onItsWay && 'opacity-60')}>
              <SharedMessageContent
                msg={isNotice ? { ...msg, content: noticeWords(msg.content, name) } : msg}
                isSelf={mine}
                senderName={isGroup && !mine ? senderName(msg.sender_id) : undefined}
                onView={onView}
                isFbTemplate={msg.msg_type === FB_TEMPLATE_MSG_TYPE}
                renderFbTemplate={() => (
                  <div className={`mb-0.5 flex ${mine ? 'justify-end' : 'justify-start'}`}><FacebookTemplateCard msg={msg} isSent={mine} /></div>
                )}
              />
            </div>
            {problem && (
              <p className="mb-1.5 flex flex-wrap justify-end gap-x-2 text-right text-13 text-destructive">
                <span className="min-w-0 [overflow-wrap:anywhere]">{problem}</span>
                {canSendAgain(msg.msg_id) && (
                  // The button goes away with the message: the cursor stays in the message box
                  <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => sendQuickChatMessageAgain(msg.msg_id)}
                    className="rounded font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
                    {tr('Gửi lại')}
                  </button>
                )}
              </p>
            )}
          </div>
        );
      }}
    />
  );
});
