/**
 * A bot's messages to one chat leave one after another, in the order their workflow steps were reached. Several runs at
 * once (a customer tapping a few commands, the app catching up after being closed) otherwise race each other to Telegram
 * and the answers arrive shuffled. Different chats still send at the same time.
 *
 * When Telegram asks to slow down (429, "retry after N"), the message waits that long and goes again instead of being
 * lost; the later messages of that chat stay behind it.
 */
import Logger from '../../utils/Logger';
import AccountSendQueue from './AccountSendQueue';

const MAX_TRIES = 3;
/** Asked to wait longer than this → reported as an error, the customer is not reading that chat any more. */
const MAX_WAIT_S = 60;

type SendResult = { success?: boolean; error?: string; /** Seconds Telegram asks to wait, when the send reports them. */ retryAfter?: number } | undefined;

/** Seconds Telegram asks to wait, from the text of a refused send; 0 = refused for another reason. */
export function floodWaitSeconds(error: unknown): number {
  const match = /retry after (\d+)/i.exec(String(error ?? ''));
  return match ? Number(match[1]) : 0;
}

export function sendInChatOrder<T extends SendResult>(botAccountId: string, chatId: string, send: () => Promise<T>): Promise<T> {
  return AccountSendQueue.getInstance().enqueue(`tgbot:${botAccountId}:${chatId}`, async () => {
    for (let attempt = 1; ; attempt += 1) {
      const result = await send();
      const wait = result?.success ? 0 : result?.retryAfter || floodWaitSeconds(result?.error);
      if (!wait || wait > MAX_WAIT_S || attempt >= MAX_TRIES) return result;
      Logger.log(`[BotSendQueue] ${botAccountId}: Telegram asks to wait ${wait} s, sending again after that`);
      // Many chats can be told to wait the same time: a little spread keeps them from coming back all at once
      await new Promise((resolve) => setTimeout(resolve, wait * 1000 + Math.random() * 1000));
    }
  });
}
