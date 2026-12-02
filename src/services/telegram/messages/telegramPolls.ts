/**
 * Telegram poll (MessageMediaPoll): a `poll` attachment saved with the message (question, options, number of voters), and the results are updated
 * afterwards (Telegram pushes UpdateMessagePoll, messages.getPollResults while the conversation is open, as in the Telegram app).
 * Previously the results were only captured when the message arrived, so Deplao showed "0 lượt bình chọn" (0 votes) forever while Telegram already had voters.
 */

import { tr } from '../../../shared/i18n';

const optionKey = (option: unknown): string => Buffer.from((option as any) || []).toString('base64');

/** base64 of a poll option's bytes: the `option` key of the saved answers, what messages.sendVote / getPollVotes take. */
export const telegramPollOptionKey = optionKey;

/** Canonical id of a Telegram peer as Deplao stores users and chats: user id, -<chat id>, -100<channel id>. */
export function telegramPeerKey(peer: any): string {
  if (peer == null) return '';
  if (typeof peer !== 'object') return String(peer);
  if (peer.userId != null) return String(peer.userId);
  if (peer.channelId != null) return `-100${String(peer.channelId)}`;
  if (peer.chatId != null) return `-${String(peer.chatId)}`;
  return '';
}

/** Recent voters of a public poll (PollResults / PollAnswerVoters `recent_voters`, Peer list) → peer ids. */
const recentVoterIds = (list: unknown): string[] => (Array.isArray(list) ? list.map(telegramPeerKey).filter(Boolean) : []);

/** `poll` attachment (saved form in messages.attachments) from the Telegram poll + results. */
export function telegramPollAttachment(poll: any, results: any): Record<string, any> {
  const question = String(poll?.question?.text || poll?.question || tr('Bình chọn'));
  const resultByOption = new Map<string, any>();
  for (const result of results?.results || []) resultByOption.set(optionKey(result?.option), result);
  return {
    type: 'poll', id: String(poll?.id || ''), question,
    closed: !!poll?.closed, multiple_choice: !!poll?.multipleChoice, quiz: !!poll?.quiz,
    open_answers: !!poll?.openAnswers, public_voters: !!poll?.publicVoters, creator: !!poll?.creator,
    total_voters: Number(results?.totalVoters || 0),
    recent_voters: recentVoterIds(results?.recentVoters),
    answers: (poll?.answers || []).map((answer: any) => {
      const option = optionKey(answer?.option);
      const result = resultByOption.get(option);
      return {
        text: String(answer?.text?.text || answer?.text || ''), option,
        voters: Number(result?.voters || 0), chosen: !!result?.chosen, correct: !!result?.correct,
        recent_voters: recentVoterIds(result?.recentVoters),
      };
    }),
  };
}

/**
 * Applies an update (`poll` when the poll itself changes, e.g. closed / option added; `results` = the results) to the saved attachments.
 * A `min` result does not carry my own choice, so keep the old "đã chọn" (chosen) state; an option without a voter count (Telegram hides it
 * until you vote or the poll closes) keeps the old count. null = not a poll message, or nothing changed.
 */
export function mergeTelegramPollUpdate(attachments: unknown, update: { poll?: any; results?: any }): string | null {
  let list: any[];
  try {
    list = typeof attachments === 'string' ? JSON.parse(attachments || '[]') : (attachments as any[]);
  } catch {
    return null;
  }
  if (!Array.isArray(list)) return null;
  const index = list.findIndex(item => item?.type === 'poll');
  if (index < 0) return null;
  const prev = list[index] || {};
  const prevAnswers: any[] = Array.isArray(prev.answers) ? prev.answers : [];
  const prevByOption = new Map<string, any>(prevAnswers.map(answer => [String(answer?.option || ''), answer]));
  const base = update.poll ? telegramPollAttachment(update.poll, null) : null;
  const results = update.results;
  const min = !!results?.min;
  const resultByOption = new Map<string, any>();
  for (const result of results?.results || []) resultByOption.set(optionKey(result?.option), result);

  const answers = (base ? base.answers : prevAnswers).map((answer: any) => {
    const option = String(answer?.option || '');
    const old = prevByOption.get(option) || {};
    const result = resultByOption.get(option);
    return {
      text: String(answer?.text || old.text || ''),
      option,
      voters: result && result.voters != null ? Number(result.voters) : Number(old.voters || 0),
      chosen: result && !min ? !!result.chosen : !!old.chosen,
      correct: result ? !!result.correct || (min && !!old.correct) : !!old.correct,
      // Comes with the option's count (hidden until a vote / the poll closes): without it keep the old list
      recent_voters: Array.isArray(result?.recentVoters) ? recentVoterIds(result.recentVoters) : (Array.isArray(old.recent_voters) ? old.recent_voters : []),
    };
  });
  const next = {
    ...prev,
    ...(base ? {
      id: base.id || prev.id, question: base.question, closed: base.closed,
      multiple_choice: base.multiple_choice, quiz: base.quiz, open_answers: base.open_answers, public_voters: base.public_voters,
      creator: base.creator,
    } : {}),
    total_voters: results?.totalVoters != null ? Number(results.totalVoters) : Number(prev.total_voters || 0),
    recent_voters: Array.isArray(results?.recentVoters)
      ? recentVoterIds(results.recentVoters)
      : (Array.isArray(prev.recent_voters) ? prev.recent_voters : []),
    answers,
  };
  if (JSON.stringify(next) === JSON.stringify(prev)) return null;
  const out = [...list];
  out[index] = next;
  return JSON.stringify(out);
}
