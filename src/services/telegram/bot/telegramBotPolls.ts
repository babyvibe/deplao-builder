/**
 * Polls in the chats of a Telegram bot, kept up to date: new votes, a poll that was closed, an option somebody added.
 * Votes come as a `poll` update that names the poll only, so the stored messages showing it are found by the poll's id (a forward keeps
 * that id: there can be several). The open chat is patched like a poll of a personal account (event:messagesRepaired): a vote is no new
 * message, so nothing becomes unread, no notification shows and no workflow starts.
 */
import Logger from '../../../utils/Logger';
import DatabaseService from '../../database/DatabaseService';
import EventBroadcaster from '../../event/EventBroadcaster';
import { normalizeBotPollAttachment } from './telegramBotMessageContent';

interface PollMessage {
  msg_id: string;
  thread_id: string;
}

interface FollowedPoll {
  messages: Promise<PollMessage[]>;
  /** Last state Telegram sent: an older one must not land on top of it after waiting for the lookup. */
  newest: any;
}

/** Past this many the oldest poll is forgotten; its next vote looks its messages up again. */
const FOLLOWED_POLLS_MAX = 200;

/**
 * Polls that got votes since the bot started, by account + poll id. The lookup goes through every message of the bot, too much to repeat
 * for each vote of a busy poll. A poll no stored message shows (another app sent it with the same bot) is kept too.
 */
const followedPolls = new Map<string, FollowedPoll>();

const pollKey = (accountId: string, pollId: string) => `${accountId}:${pollId}`;

function findPollMessages(accountId: string, pollId: string): Promise<PollMessage[]> {
  return DatabaseService.getInstance().queryAsync<PollMessage>(
    `SELECT msg_id, thread_id FROM messages
     WHERE owner_zalo_id = ? AND channel = 'telegram_bot' AND msg_type = 'telegram.poll' AND attachments LIKE ?`,
    [accountId, `%"id":"${pollId}"%`],
  ).catch((err: any) => {
    followedPolls.delete(pollKey(accountId, pollId));
    Logger.warn(`[TelegramBot] ${accountId}: messages of poll ${pollId} not found: ${err?.message}`);
    return [];
  });
}

/** Stored attachments with the new state of the poll in them; what is next to it (where a forward came from) stays. null = nothing to change. */
function withPollState(stored: string | undefined, poll: any): any[] | null {
  let attachments: any[] = [];
  try { attachments = JSON.parse(stored || '[]'); } catch { return null; }
  const state = normalizeBotPollAttachment(poll);
  const index = attachments.findIndex((item) => item?.type === 'poll' && String(item.id) === state.id);
  if (index < 0 || JSON.stringify(attachments[index]) === JSON.stringify(state)) return null;
  return attachments.map((item, at) => (at === index ? state : item));
}

function savePollState(accountId: string, message: PollMessage, poll: any): void {
  const db = DatabaseService.getInstance();
  const msgId = String(message.msg_id);
  const threadId = String(message.thread_id);
  const row = db.queryOne<{ attachments: string }>(
    `SELECT attachments FROM messages
     WHERE msg_id = ? AND owner_zalo_id = ? AND thread_id = ? AND channel = 'telegram_bot' AND msg_type = 'telegram.poll'`,
    [msgId, accountId, threadId],
  );
  const attachments = withPollState(row?.attachments, poll);
  if (!attachments) return;
  db.run(
    `UPDATE messages SET attachments = ? WHERE msg_id = ? AND owner_zalo_id = ? AND thread_id = ? AND channel = 'telegram_bot'`,
    [JSON.stringify(attachments), msgId, accountId, threadId],
  );
  EventBroadcaster.emit('event:messagesRepaired', { zaloId: accountId, threadId, items: [{ msgId, attachments }] });
}

function savePollStates(accountId: string, messages: readonly PollMessage[], poll: any): void {
  try {
    for (const message of messages) savePollState(accountId, message, poll);
  } catch (err: any) {
    Logger.warn(`[TelegramBot] ${accountId}: poll ${poll?.id} not updated: ${err?.message}`);
  }
}

/** New state of a poll: every stored message that shows it gets it. Never throws; messages of the bot do not wait for it. */
export async function updateBotPoll(accountId: string, poll: any): Promise<void> {
  const pollId = String(poll?.id || '');
  if (!pollId) return;
  const key = pollKey(accountId, pollId);
  let followed = followedPolls.get(key);
  if (!followed) {
    followed = { messages: findPollMessages(accountId, pollId), newest: poll };
    followedPolls.set(key, followed);
    if (followedPolls.size > FOLLOWED_POLLS_MAX) followedPolls.delete(followedPolls.keys().next().value as string);
  }
  followed.newest = poll;
  const messages = await followed.messages;
  if (followed.newest === poll) savePollStates(accountId, messages, poll);
}

/** A message showing a poll was stored and announced: when the poll is being followed, its next votes reach this message too. */
export function followBotPollMessage(accountId: string, threadId: string, msgId: string, attachments: any[]): void {
  const pollId = attachments.find((item) => item?.type === 'poll')?.id;
  const followed = pollId ? followedPolls.get(pollKey(accountId, String(pollId))) : undefined;
  if (!followed) return;
  followed.messages = followed.messages.then((messages) => {
    const message = { msg_id: msgId, thread_id: threadId };
    // Somebody voted before Telegram answered the bot's sendPoll: that vote had no message to go to yet
    if (!messages.length) savePollStates(accountId, [message], followed.newest);
    return [...messages, message];
  });
}

/** The bot stopped: its polls are looked up again after the next start. */
export function forgetBotPolls(accountId: string): void {
  for (const key of followedPolls.keys()) {
    if (key.startsWith(`${accountId}:`)) followedPolls.delete(key);
  }
}
