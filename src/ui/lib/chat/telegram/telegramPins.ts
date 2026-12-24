/**
 * Pin / unpin on Telegram, before Deplao's own list of pins changes. Other channels: nothing to do here.
 * Test: src/__tests__/chat/telegramPins.test.ts
 */
import ipc from '@/lib/ipc';
import { isTelegramBot, isTelegramUser } from '@/lib/channels/channelHelper';
import { tr } from '../../../../shared/i18n';

export interface TelegramPinOutcome {
  /** Personal account: its list follows Telegram, so a refusal (this text) stops the action. */
  stopped?: string;
  /** Bot: in a group it needs the pin right, and many have none. Its pins then live in Deplao only; this text says why. */
  deplaoOnly?: string;
}

export async function changeTelegramPin(
  channel: string | undefined,
  target: { accountId: string; chatId: string; messageId: string },
  action: 'pin' | 'unpin',
): Promise<TelegramPinOutcome> {
  if (isTelegramUser(channel)) {
    const res = await ipc.telegramUser?.pinMessage(action === 'unpin' ? { ...target, unpin: true } : target);
    return res?.success ? {} : { stopped: res?.error || tr('lỗi không xác định') };
  }
  if (isTelegramBot(channel)) {
    const res = await (action === 'unpin' ? ipc.telegram?.unpinChatMessage?.(target) : ipc.telegram?.pinMessage(target));
    return res?.success ? {} : { deplaoOnly: res?.error || tr('lỗi không xác định') };
  }
  return {};
}
