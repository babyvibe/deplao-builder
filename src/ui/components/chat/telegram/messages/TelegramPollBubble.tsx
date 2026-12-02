/**
 * Telegram poll, laid out like the Telegram app: the question, the kind of poll, then the options. Before voting each option is a radio
 * (several choices: checkboxes and a Bình chọn button); after voting or once the poll is closed each option shows its share, a bar and
 * its number of votes, the chosen one with a tick (quiz: right answer green, a wrong pick red). Voting goes to Telegram
 * (telegramUser:votePoll, messages.sendVote) and the answer carries the new results; a vote can be taken back (not in a quiz).
 * Public polls show who voted, as in Telegram: the pictures of the latest voters by each option, and "Xem kết quả" (once the account
 * voted or the poll closed) opens every option's voters (TelegramPollResultsDialog).
 * Read-only: Telegram Bot channels (bots cannot vote) and the old group's polls shown in an upgraded supergroup.
 */
import React from 'react';
import { CheckIcon, CloseIcon } from '@/components/common/icons';
import ipc from '@/lib/ipc';
import { isTelegramUser } from '@/lib/channels/channelHelper';
import { useAppStore } from '@/store/app/appStore';
import { useChatStore } from '@/store/chat/chatStore';
import { PollVoterAvatar, type PollPerson } from '../../polls/PollVoterAvatar';
import TelegramPollResultsDialog from './TelegramPollResultsDialog';
import { tr } from '../../../../../shared/i18n';

type TelegramPollOption = {
  text: string;
  /** base64 option bytes (what messages.sendVote takes); '' on polls saved before votes were possible */
  option: string;
  voters: number;
  chosen: boolean;
  correct: boolean;
  /** Latest voters of this option (public polls; ids of users / chats) */
  recentVoters: string[];
};

type TelegramPoll = {
  question: string;
  options: TelegramPollOption[];
  totalVoters: number;
  closed: boolean;
  multipleChoice: boolean;
  quiz: boolean;
  /** Voters shown by name (null = not known: polls saved before Deplao kept it) */
  publicVoters: boolean | null;
  /** The account made this poll (Telegram shows it the voters without voting) */
  creator: boolean;
};

function readPoll(msg: any): TelegramPoll | null {
  try {
    const rawAttachments = typeof msg?.attachments === 'string'
      ? JSON.parse(msg.attachments || '[]')
      : (msg?.attachments || []);
    const poll = Array.isArray(rawAttachments)
      ? rawAttachments.find((attachment: any) => attachment?.type === 'poll')
      : null;
    if (!poll) return null;

    const options = (poll.answers || poll.options || []).map((answer: any) => ({
      text: String(typeof answer === 'string' ? answer : answer?.text || ''),
      option: String(answer?.option || ''),
      voters: Number(answer?.voters ?? answer?.voter_count ?? 0),
      chosen: !!answer?.chosen,
      correct: !!answer?.correct,
      recentVoters: Array.isArray(answer?.recent_voters) ? answer.recent_voters.map(String).filter(Boolean) : [],
    })).filter((answer: TelegramPollOption) => answer.text);

    return {
      question: String(poll.question || msg?.content || tr('Bình chọn')),
      options,
      totalVoters: Number(poll.total_voters ?? poll.total_voter_count ?? 0),
      closed: !!(poll.closed ?? poll.is_closed),
      multipleChoice: !!(poll.multiple_choice ?? poll.allows_multiple_answers),
      quiz: !!poll.quiz,
      publicVoters: poll.public_voters != null ? !!poll.public_voters : poll.is_anonymous != null ? !poll.is_anonymous : null,
      creator: !!poll.creator,
    };
  } catch {
    return null;
  }
}

function pollKindLabel(poll: TelegramPoll): string {
  if (poll.closed) return poll.quiz ? tr('Đố vui đã kết thúc') : tr('Bình chọn đã đóng');
  if (poll.quiz) return tr('Đố vui');
  const base = poll.publicVoters == null ? tr('Bình chọn') : poll.publicVoters ? tr('Bình chọn công khai') : tr('Bình chọn ẩn danh');
  return poll.multipleChoice ? `${base} · ${tr('Chọn nhiều')}` : base;
}

const MAX_OPTION_AVATARS = 3;

export default function TelegramPollBubble({ msg, isSent, accountId, readOnly = false, getPerson }: {
  msg: any;
  isSent: boolean;
  /** Account that votes; without it the card is read-only. */
  accountId?: string;
  /** No voting (who voted can still be seen) */
  readOnly?: boolean;
  /** Name + picture of a voter (window/rows/pollPeople); without it no voter pictures on the card. */
  getPerson?: (id: string) => PollPerson;
}) {
  const poll = React.useMemo(() => readPoll(msg), [msg]);
  const showNotification = useAppStore(s => s.showNotification);
  const [pending, setPending] = React.useState(false);
  const [picked, setPicked] = React.useState<string[]>([]);
  const [resultsOpen, setResultsOpen] = React.useState(false);
  if (!poll) return null;

  const voted = poll.options.some(option => option.chosen);
  const canVote = !readOnly && !poll.closed && !!accountId && !!msg?.thread_id && /^\d+$/.test(String(msg?.msg_id || ''))
    && poll.options.every(option => !!option.option);
  const showResults = voted || poll.closed || !canVote;
  const total = poll.totalVoters || poll.options.reduce((sum, option) => sum + option.voters, 0);
  const hasCounts = poll.options.some(option => option.voters > 0);
  // Who voted: public polls (or not known yet: saved before Deplao kept the flag), as Telegram allows: after voting, once closed, or the
  // poll's maker. Personal account only (a bot cannot ask), the old group's polls included
  const canSeeVoters = poll.publicVoters !== false && total > 0 && isTelegramUser(msg?.channel) && !!accountId && !!msg?.thread_id
    && /^\d+$/.test(String(msg?.msg_id || '')) && poll.options.every(option => !!option.option) && (voted || poll.closed || poll.creator);

  const vote = async (options: string[]) => {
    if (pending || !canVote) return;
    setPending(true);
    try {
      const res = await ipc.telegramUser?.votePoll?.({ accountId: accountId!, chatId: String(msg.thread_id), messageId: String(msg.msg_id), options });
      if (!res?.success) {
        showNotification(res?.error || tr('Không gửi được bình chọn'), 'error');
        return;
      }
      if (res.attachments) useChatStore.getState().patchMessage(accountId!, String(msg.thread_id), String(msg.msg_id), { attachments: res.attachments } as any);
      setPicked([]);
    } catch (err: any) {
      showNotification(err?.message || tr('Không gửi được bình chọn'), 'error');
    } finally {
      setPending(false);
    }
  };

  const onPick = (option: TelegramPollOption) => {
    if (!canVote || pending || showResults) return;
    if (!poll.multipleChoice) { void vote([option.option]); return; }
    setPicked(prev => prev.includes(option.option) ? prev.filter(value => value !== option.option) : [...prev, option.option]);
  };

  // Accent of the card: Telegram's blue on received messages, white on my own (sent bubbles are blue already)
  const accentText = isSent ? 'text-white' : 'text-primary';
  const accentBg = isSent ? 'bg-white/85' : 'bg-primary';
  const trackBg = isSent ? 'bg-white/20' : 'bg-foreground/10';
  const mutedText = isSent ? 'text-white/70' : 'text-muted-foreground';

  return (
    <div className="min-w-[260px] max-w-sm px-2 pb-0.5 pt-1 text-foreground">
      <p className="break-words text-[15px] font-semibold leading-snug">{poll.question}</p>
      <p className={`mt-0.5 text-xs ${mutedText}`}>{pollKindLabel(poll)}</p>

      <div className="mt-3 space-y-2.5">
        {poll.options.map((option, index) => {
          const percentage = total > 0 ? Math.round(option.voters / total * 100) : 0;
          const quizMark = poll.quiz && showResults && (option.correct || option.chosen);
          const wrongPick = poll.quiz && option.chosen && !option.correct && showResults;
          if (showResults) {
            return (
              <div key={`${option.option || option.text}-${index}`} className="flex items-start gap-2">
                <span className="w-10 flex-none pt-px text-right text-[13px] font-semibold tabular-nums">
                  {hasCounts || poll.closed ? `${percentage}%` : ''}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-start gap-2">
                    <span className="min-w-0 flex-1 break-words text-sm leading-snug">{option.text}</span>
                    {getPerson && option.recentVoters.length > 0 && (
                      <span className="mt-px flex flex-none -space-x-1" title={option.recentVoters.map(id => getPerson(id).name).join(', ')}>
                        {option.recentVoters.slice(0, MAX_OPTION_AVATARS).map(id => <PollVoterAvatar key={id} person={getPerson(id)} />)}
                      </span>
                    )}
                    {option.voters > 0 && <span className={`flex-none text-xs tabular-nums ${mutedText}`}>{option.voters}</span>}
                  </div>
                  <div className="mt-1.5 flex items-center gap-1.5">
                    {(option.chosen || quizMark) && (
                      <span className={`flex h-4 w-4 flex-none items-center justify-center rounded-full text-white ${
                        wrongPick ? 'bg-red-500' : poll.quiz && option.correct ? 'bg-emerald-500' : accentBg
                      }`}>
                        {wrongPick ? <CloseIcon className="h-2.5 w-2.5" /> : <CheckIcon className={`h-2.5 w-2.5 ${isSent && !poll.quiz ? 'text-bubble-out' : ''}`} />}
                      </span>
                    )}
                    <div className={`h-1.5 flex-1 overflow-hidden rounded-full ${trackBg}`}>
                      <div
                        className={`h-full rounded-full transition-[width] duration-300 ${
                          poll.quiz && option.correct ? 'bg-emerald-500' : wrongPick ? 'bg-red-500' : accentBg
                        }`}
                        style={{ width: `${Math.max(percentage, option.voters > 0 ? 2 : 0)}%` }}
                      />
                    </div>
                  </div>
                </div>
              </div>
            );
          }
          const isPicked = picked.includes(option.option);
          return (
            <button
              key={`${option.option || option.text}-${index}`}
              type="button"
              disabled={pending}
              onClick={() => onPick(option)}
              className="group flex w-full items-center gap-2.5 rounded-lg py-1 text-left transition-colors disabled:opacity-60"
            >
              <span className={`flex h-[18px] w-[18px] flex-none items-center justify-center border-2 transition-colors ${
                poll.multipleChoice ? 'rounded-md' : 'rounded-full'
              } ${isPicked ? `${accentBg} border-transparent` : `${isSent ? 'border-white/60' : 'border-muted-foreground/60'} group-hover:border-primary`}`}>
                {isPicked && <CheckIcon className={`h-3 w-3 ${isSent ? 'text-bubble-out' : 'text-white'}`} />}
              </span>
              <span className="min-w-0 flex-1 break-words text-sm leading-snug">{option.text}</span>
            </button>
          );
        })}
      </div>

      <div className={`mt-3 flex min-h-[20px] flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs ${mutedText}`}>
        {pending && <span className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true" />}
        {canVote && !showResults && poll.multipleChoice ? (
          <button
            type="button"
            disabled={pending || picked.length === 0}
            onClick={() => vote(picked)}
            className={`rounded-md px-3 py-1 text-[13px] font-semibold transition-colors disabled:opacity-40 ${accentText} hover:bg-foreground/10`}
          >
            {tr('Bình chọn')}
          </button>
        ) : (
          <span>{total > 0 ? tr('{{total}} lượt bình chọn', { total }) : tr('Chưa có ai bình chọn')}</span>
        )}
        {canSeeVoters && (
          <button
            type="button"
            onClick={() => setResultsOpen(true)}
            className={`font-medium hover:underline ${accentText}`}
          >
            {tr('Xem kết quả')}
          </button>
        )}
        {canVote && voted && !poll.quiz && (
          <button
            type="button"
            disabled={pending}
            onClick={() => vote([])}
            className={`font-medium hover:underline disabled:opacity-50 ${accentText}`}
          >
            {tr('Rút lại')}
          </button>
        )}
      </div>
      {resultsOpen && (
        <TelegramPollResultsDialog
          open
          onOpenChange={setResultsOpen}
          accountId={accountId!}
          chatId={String(msg.thread_id)}
          messageId={String(msg.msg_id)}
          question={poll.question}
          options={poll.options}
          total={total}
          quiz={poll.quiz}
          getPerson={getPerson}
        />
      )}
    </div>
  );
}
