/**
 * Telegram to another chat of the same account (personal account or bot): Telegram forwards the messages itself, so the recipient
 * sees "Chuyển tiếp từ …", an album stays an album and nothing is uploaded again. The rest of a forward job (another account,
 * another channel) goes out as new messages, see forwardSend.ts.
 */
import type { Channel } from '../../../../configs/channels/channelConfig';
import { TELEGRAM_FORWARD_MAX, telegramMessageNumber } from '../../../../shared/telegram/telegramForward';
import type { ForwardResult } from '../../channels/adapters/ChannelAdapter';
import { getAdapter } from '../../channels/adapters/registry';
import { isTelegram, isTelegramBot } from '../../channels/channelHelper';
import { getForwardPlan } from './forwardSupport';

/** Messages of a job that go out together, in order. A unit is one message or one album. */
export interface ForwardRun {
  units: any[][];
  /** Chat they come from when Telegram forwards them; missing = sent as new messages. */
  telegramSource?: string;
}

const sourceThread = (msg: any): string => String(msg?.thread_id || msg?.chat_id || '');
const messageNumber = (msg: any): number => telegramMessageNumber(msg?.msg_id) || 0;

/** The chat a unit comes from when Telegram can forward it with this account, '' when it cannot. */
function telegramSourceOf(unit: any[], accountId: string, channel: string, sourceAccountId?: string | null): string {
  const source = sourceThread(unit[0]);
  const forwardable = (msg: any) => msg?.channel === channel
    && String(msg.owner_zalo_id || sourceAccountId || '') === accountId
    && sourceThread(msg) === source
    // A message still being sent has no number yet
    && messageNumber(msg) > 0
    && getForwardPlan(msg).kind !== 'unsupported';
  return unit.length > 0 && unit.every(forwardable) ? source : '';
}

/**
 * Splits the units of a job into runs, keeping their order. Telegram takes up to 100 messages of one chat at once, numbers going up;
 * a bot forwards one unit at a time, because the Bot API only returns the new message when it is a single one.
 */
export function planForwardRuns(
  units: any[][],
  target: { accountId: string; channel?: string },
  sourceAccountId?: string | null,
): ForwardRun[] {
  const { accountId, channel } = target;
  if (!channel || !isTelegram(channel)) return [{ units }];
  const runs: ForwardRun[] = [];
  let lastNumber = 0;
  let size = 0;
  for (const unit of units) {
    const telegramSource = telegramSourceOf(unit, accountId, channel, sourceAccountId);
    const run = runs[runs.length - 1];
    if (!telegramSource) {
      if (run && !run.telegramSource) run.units.push(unit);
      else runs.push({ units: [unit] });
      continue;
    }
    const album = [...unit].sort((a, b) => messageNumber(a) - messageNumber(b));
    const joins = !isTelegramBot(channel) && run?.telegramSource === telegramSource
      && messageNumber(album[0]) > lastNumber && size + album.length <= TELEGRAM_FORWARD_MAX;
    if (joins) run.units.push(album);
    else runs.push({ units: [album], telegramSource });
    size = joins ? size + album.length : album.length;
    lastNumber = messageNumber(album[album.length - 1]);
  }
  return runs;
}

/** Forwards a run (telegramSource set) through Telegram. Never throws: main answers with what went out and why not. */
export function forwardThroughTelegram(
  run: ForwardRun,
  target: { accountId: string; threadId: string; threadType: number; channel: string },
): Promise<ForwardResult> {
  const messageIds = run.units.flat().map((msg) => String(messageNumber(msg)));
  return getAdapter(target.channel as Channel).forwardMessage({
    accountId: target.accountId,
    messageId: messageIds[0],
    messageIds,
    sourceThreadId: run.telegramSource,
    targetThreadId: target.threadId,
    threadType: target.threadType,
  });
}

/**
 * Units still to be sent as new messages after Telegram answered: the ones it left out (deleted there but kept in Deplao), or all of
 * them when the source cannot be forwarded (protected chat, chat the account left). Any other failure leaves nothing to send again.
 */
export function unitsToSendAsNew(run: ForwardRun, result: ForwardResult): any[][] {
  if (!result.success) return result.sendAsCopy ? run.units : [];
  const missing = new Set(result.missingIds || []);
  if (!missing.size) return [];
  return run.units.map((unit) => unit.filter((msg) => missing.has(String(messageNumber(msg))))).filter((unit) => unit.length > 0);
}
