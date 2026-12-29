/**
 * Under a Facebook Page message: the quick replies the customer saw (dim, only they can press them), who answered when it was not
 * sent from here, "Khách bấm nút" on the message a press made, "Đã chuyển tiếp"; under a comment "Đã ẩn", "Đã sửa", "Đã nhắn riêng".
 */
import React from 'react';
import { EyeOffIcon } from '@/components/common/icons';
import { tr } from '../../../../shared/i18n';
import type { FbpChoice } from '../../../../models/facebookPage';
import type { FbpExtras } from './fbpMessageView';

/** Facebook fills in the customer's own phone number or email: the shop only offers the kind. */
const choiceTitle = (choice: FbpChoice): string =>
  choice.title || (choice.type === 'user_phone_number' ? tr('Số điện thoại') : choice.type === 'user_email' ? tr('Email') : '');

function PressIcon() {
  return (
    <svg className="size-3 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M9 11V5.5a1.5 1.5 0 0 1 3 0V11m0 0V9.5a1.5 1.5 0 0 1 3 0V11m0 0a1.5 1.5 0 0 1 3 0v4a6 6 0 0 1-6 6h-1a6 6 0 0 1-5-2.7L4 15a1.6 1.6 0 0 1 2.6-1.8L9 15" />
    </svg>
  );
}

/** What became of a comment, in one line. Also under the comments of a whole post. */
export function CommentNotes({ comment }: { comment: NonNullable<FbpExtras['comment']> }) {
  return (
    <span className="inline-flex items-center gap-1 px-1 text-11 text-muted-foreground">
      {comment.hidden && (
        <span className="inline-flex items-center gap-1" title={tr('Khách và bạn bè của họ vẫn thấy bình luận này, người khác thì không')}>
          <EyeOffIcon className="size-3 shrink-0" />{tr('Đã ẩn')}
        </span>
      )}
      {[comment.edited && tr('Đã sửa'), comment.answeredPrivately && tr('Đã nhắn riêng')].filter(Boolean)
        .map((note, i) => <span key={i}>{(i || comment.hidden) ? `· ${note}` : note}</span>)}
    </span>
  );
}

export function FbpMessageExtras({ extras, isSent, className = '' }: { extras: FbpExtras; isSent: boolean; className?: string }) {
  const { pressed, choices, by, forwarded, comment } = extras;
  const notes = [
    forwarded && tr('Đã chuyển tiếp'),
    by && (by.name ? tr('Trả lời bởi {{name}}', { name: by.name }) : tr('Gửi từ ứng dụng khác')),
  ].filter(Boolean).join(' · ');
  return (
    // Received: lined up with the bubble, past the avatar (w-7) and the gap after it
    <div className={`flex max-w-[min(100%,30rem)] flex-col gap-1 select-none ${isSent ? 'items-end' : 'items-start pl-9'} ${className}`} data-fbp-extras>
      {choices.length > 0 && (
        <div className={`flex flex-wrap gap-1.5 ${isSent ? 'justify-end' : ''}`} title={tr('Nút trả lời nhanh khách thấy dưới tin này')}>
          {choices.map((choice, i) => (
            <span key={i} className="inline-flex max-w-[16rem] items-center gap-1.5 rounded-full border border-border px-2.5 py-1 text-xs text-muted-foreground">
              {choice.image && <img src={choice.image} alt="" loading="lazy" referrerPolicy="no-referrer" className="size-4 shrink-0 rounded-full object-cover" />}
              <span className="truncate">{choiceTitle(choice)}</span>
            </span>
          ))}
        </div>
      )}
      {pressed && (
        <span className="inline-flex items-center gap-1 px-1 text-11 text-muted-foreground" title={pressed.payload || undefined}>
          <PressIcon />
          {pressed.isButton ? tr('Khách bấm nút') : tr('Khách chọn câu trả lời nhanh')}
        </span>
      )}
      {notes && <span className="px-1 text-11 text-muted-foreground">{notes}</span>}
      {comment && <CommentNotes comment={comment} />}
    </div>
  );
}
