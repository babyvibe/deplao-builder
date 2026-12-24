/**
 * Forward of a personal account (messages.forwardMessages): Telegram copies the messages itself and puts "Chuyển tiếp từ …" on them.
 * GramJS does not hand the answer of a call to the update handlers, so every new message in it is saved here through the same path as
 * a message sent from another device; without that the forward would only show in Deplao after the next history sync.
 */
import { TELEGRAM_FORWARD_MAX, telegramMessageNumber, type TelegramForwardResult } from '../../../shared/telegram/telegramForward';
import { tr } from '../../../shared/i18n';
import { rawTelegramError } from '../channels/manage/manageContext';
import { telegramForwardFailure } from './telegramForwardRefusal';

export interface TelegramForwardDeps {
  /** Connected GramJS client. */
  client: any;
  /** Peer of a chat as Telegram wants it in a request; throws when this account does not know the chat. */
  inputPeer(chatId: string): Promise<any>;
  /** Saves one message of the answer and announces it to the app. */
  save(message: any): Promise<unknown>;
  /** Sentence for a Telegram error name; returns it unchanged when unknown. */
  friendlyError(raw: string): string;
  log(level: 'info' | 'warn', event: string, data: Record<string, unknown>): void;
}

export interface TelegramForwardRequest {
  fromChatId: string;
  toChatId: string;
  messageIds: readonly string[];
}

/** New message number per forwarded message, in the order asked; undefined = Telegram left it out. null = the answer names none. */
function forwardedNumbers(request: any, result: any): Array<number | undefined> | null {
  const byRandomId = new Map<string, number>();
  for (const update of result?.updates || []) {
    if (update?.className === 'UpdateMessageID') byRandomId.set(String(update.randomId), Number(update.id));
  }
  if (!byRandomId.size) return null;
  return (request.randomId || []).map((randomId: unknown) => byRandomId.get(String(randomId)));
}

/**
 * The new messages of the answer, ready to read: names of the sender and of the source come from the users and chats next to them.
 * Not client._getResponseMessage: it cannot read an answer with the results of a forwarded poll in it.
 */
function forwardedMessages(client: any, result: any, sent: ReadonlySet<number>, toPeer: any): any[] {
  const { utils } = require('telegram');
  const entities = new Map([...(result.users || []), ...(result.chats || [])].map((entity: any) => [utils.getPeerId(entity), entity]));
  const messages: any[] = [];
  for (const update of result.updates || []) {
    if (update?.className !== 'UpdateNewMessage' && update?.className !== 'UpdateNewChannelMessage') continue;
    if (!sent.has(Number(update.message?.id))) continue;
    update.message._finishInit(client, entities, toPeer);
    messages.push(update.message);
  }
  return messages;
}

export async function forwardTelegramMessages(deps: TelegramForwardDeps, forward: TelegramForwardRequest): Promise<TelegramForwardResult> {
  const { fromChatId, toChatId } = forward;
  const ids: number[] = [];
  for (const messageId of forward.messageIds) {
    const id = telegramMessageNumber(messageId);
    // A message that is still being sent, or never was a Telegram message
    if (id === null) return { success: false, error: tr('Tin nhắn này không còn trên Telegram'), sendAsCopy: true };
    ids.push(id);
  }
  if (!ids.length) return { success: false, error: tr('Chưa chọn tin nhắn để chuyển tiếp') };
  if (ids.length > TELEGRAM_FORWARD_MAX) {
    return { success: false, error: tr('Mỗi lần chuyển tiếp tối đa {{max}} tin', { max: TELEGRAM_FORWARD_MAX }) };
  }

  let toPeer: any;
  try {
    toPeer = await deps.inputPeer(toChatId);
  } catch (err: any) {
    return { success: false, error: String(err?.message || err) };
  }
  let fromPeer: any;
  try {
    fromPeer = await deps.inputPeer(fromChatId);
  } catch (err: any) {
    return { success: false, error: String(err?.message || err), sendAsCopy: true };
  }

  const { Api } = require('telegram');
  const request = new Api.messages.ForwardMessages({ fromPeer, id: ids, toPeer });
  let result: any;
  try {
    result = await deps.client.invoke(request);
  } catch (err: any) {
    const raw = rawTelegramError(err);
    const failure = telegramForwardFailure(raw, Number(err?.code) || 0, deps.friendlyError);
    deps.log('warn', 'FORWARD_FAILED', { fromChatId, toChatId, count: ids.length, error: raw, sendAsCopy: !!failure.sendAsCopy });
    return { success: false, ...failure };
  }

  // From here on the messages are out: nothing below may turn the forward into a failure (it would be sent again)
  const numbers = forwardedNumbers(request, result);
  const sent = (numbers || []).filter((id): id is number => id !== undefined);
  const messageIds = sent.map(String);
  const missingIds = numbers ? ids.filter((_, index) => numbers[index] === undefined).map(String) : [];
  let messages: any[] = [];
  try {
    messages = forwardedMessages(deps.client, result, new Set(sent), toPeer);
  } catch (err: any) {
    deps.log('warn', 'FORWARD_ANSWER_UNREADABLE', { toChatId, error: rawTelegramError(err) });
  }
  for (const message of messages) {
    try {
      await deps.save(message);
    } catch (err: any) {
      deps.log('warn', 'FORWARD_PERSIST_FAILED', { toChatId, messageId: String(message.id), error: rawTelegramError(err) });
    }
  }
  deps.log('info', 'FORWARDED', { fromChatId, toChatId, requested: ids.length, sent: messageIds.length, saved: messages.length, missing: missingIds.length });
  return {
    success: true,
    ...(messageIds.length ? { messageId: messageIds[0], messageIds } : {}),
    ...(missingIds.length ? { missingIds } : {}),
  };
}
