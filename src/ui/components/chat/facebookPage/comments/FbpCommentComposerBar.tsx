/**
 * Line above the composer of a comment conversation: who will read what is being typed. An answer is public; a private message goes to
 * the customer's Messenger, once per comment. The composer keeps a text of its own for each of the two (MessageInput).
 */
import { useEffect, useMemo } from 'react';
import { GlobeIcon, LockIcon, MessageIcon } from '@/components/common/icons';
import { Spinner } from '@/components/common/PageLoading';
import { Button, SegmentedControl } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useChatStore } from '@/store/chat/chatStore';
import { fbpThreadKey, useFbpPostStore } from '@/store/facebookPage/fbpPostStore';
import { tr } from '../../../../../shared/i18n';
import { openPrivateChatOf, targetOfMessage, writeInPrivate } from './fbpCommentActions';
import { privateChoice } from './fbpComposer';

interface Props {
  accountId: string;
  threadId: string;
  /** The comment that is being answered in private; '' = the answer is public. */
  privateTo: string;
}

export function FbpCommentComposerBar({ accountId, threadId, privateTo }: Props) {
  const key = fbpThreadKey(accountId, threadId);
  const messages = useChatStore((s) => s.messages[key]);
  const quote = useChatStore((s) => s.replyTo);
  const hasChat = useFbpPostStore((s) => !!s.threads[key]?.hasChat);
  const sending = useFbpPostStore((s) => !!s.privateSending[key]) && !!privateTo;
  const quotedId = quote?.thread_id === threadId ? String(quote.msg_id) : '';
  const { target, done } = useMemo(() => privateChoice(messages, quotedId), [messages, quotedId]);
  const comment = useMemo(() => (privateTo ? messages?.find((msg) => String(msg.msg_id) === privateTo) : undefined), [messages, privateTo]);
  const stillOpen = useMemo(() => !comment || targetOfMessage(comment)?.privateReply === 'can', [comment]);

  const goPublic = () => useFbpPostStore.getState().setPrivate(accountId, threadId, null);

  // Quoting a comment means answering it under the post. The live quote: this also runs while the composer still changes from the one of the last conversation.
  useEffect(() => {
    if (privateTo && useChatStore.getState().replyTo?.thread_id === threadId) goPublic();
  }, [quote, privateTo, threadId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Answered in private meanwhile, by a colleague or on Facebook, or deleted: Facebook takes one message per comment
  useEffect(() => { if (privateTo && !stillOpen) goPublic(); }, [privateTo, stillOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  const words = comment?.content?.replace(/\s+/g, ' ').trim();
  const about = words ? tr('Chỉ khách đọc được, gửi một lần cho bình luận "{{text}}"', { text: words }) : tr('Chỉ khách đọc được, mỗi bình luận gửi một lần');

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-1.5">
      <SegmentedControl
        size="sm" className="flex-shrink-0" aria-label={tr('Ai đọc được')} value={privateTo ? 'private' : 'public'}
        onValueChange={(mode) => (mode === 'public' ? goPublic() : writeInPrivate({ accountId, threadId, id: target }))}
        items={[
          { value: 'public', label: tr('Trả lời công khai'), icon: <GlobeIcon className="size-4" /> },
          {
            value: 'private', label: tr('Nhắn riêng'), icon: <LockIcon className="size-4" />, disabled: !target && !privateTo,
            title: target || privateTo ? tr('Gửi vào Messenger, chỉ khách đọc được')
              : done ? tr('Đã nhắn riêng khách này, bạn nhắn tiếp trong Messenger') : tr('Facebook không cho nhắn riêng các bình luận này'),
          },
        ]}
      />
      {privateTo ? (
        <span className="flex min-w-[10rem] flex-1 items-center gap-2 text-13 text-muted-foreground">
          {sending && <Spinner size={3} />}
          <span className={cn('min-w-0 truncate', words && 'pv-message')} title={about}>{sending ? tr('Đang gửi tin nhắn riêng…') : about}</span>
        </span>
      ) : <span className="flex-1" />}
      {(hasChat || done) && (
        <Button size="sm" variant="ghost" leftIcon={<MessageIcon className="size-4" />} onClick={() => openPrivateChatOf(accountId, threadId)}>{tr('Mở tin nhắn')}</Button>
      )}
    </div>
  );
}
