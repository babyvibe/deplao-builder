/**
 * What a refused forward means, for a personal account (error code of messages.forwardMessages) and a bot (description of the Bot API):
 * a sentence for the user, and what can still be done with the messages.
 *
 * Only a refusal says that nothing went out. After a time-out or a lost connection the messages may be there already, so neither
 * `sendAsCopy` nor `tryOneByOne` is set and nobody sends them a second time.
 */
import type { TelegramForwardResult } from '../../../shared/telegram/telegramForward';
import { tr } from '../../../shared/i18n';

type ForwardFailure = Pick<TelegramForwardResult, 'error' | 'sendAsCopy' | 'tryOneByOne' | 'retryAfter'>;

/** Answers that mean "refused, nothing went out" (MTProto error code, HTTP status of the Bot API). A 5xx or no answer does not say that. */
const REFUSED_CODES: ReadonlySet<number> = new Set([400, 403, 406, 420, 429]);

interface Refusal {
  test: RegExp;
  text: (seconds: number) => string;
  /** The source is the reason: the content can be sent as a new message. */
  sendAsCopy?: true;
  /** Only some of the messages are not allowed there. */
  tryOneByOne?: true;
}

/** The first match wins. */
const REFUSALS: Refusal[] = [
  // ── Too fast: a copy would have to wait as well ─────────────────────────────
  {
    test: /SLOWMODE_WAIT_(\d+)|wait of (\d+) seconds is required before sending another message/i,
    text: (seconds) => tr('Nhóm đang bật chế độ chậm, thử lại sau {{seconds}} giây', { seconds }),
  },
  {
    test: /FLOOD_WAIT_(\d+)|wait of (\d+) seconds|retry after (\d+)/i,
    text: (seconds) => tr('Telegram đang giới hạn, thử lại sau {{seconds}} giây', { seconds }),
  },
  { test: /FLOOD|USER_RESTRICTED|Too Many Requests/i, text: () => tr('Telegram đang hạn chế thao tác của tài khoản này, thử lại sau') },
  // ── The source: message or chat ─────────────────────────────────────────────
  {
    test: /CHAT_FORWARDS_RESTRICTED|can't be forwarded|protected content/i,
    text: () => tr('Nhóm / kênh này chặn sao chép và chuyển tiếp'), sendAsCopy: true,
  },
  {
    test: /MESSAGE_ID_INVALID|MSG_ID_INVALID|MESSAGE_IDS_EMPTY|message to forward not found|no messages to forward/i,
    text: () => tr('Tin nhắn này không còn trên Telegram'), sendAsCopy: true,
  },
  // Telegram does not say which of the two chats it means; when it is the target, sending a copy is refused as well
  {
    test: /CHANNEL_PRIVATE|CHANNEL_INVALID|CHAT_ID_INVALID|PEER_ID_INVALID|chat not found|bot was kicked|bot is not a member/i,
    text: () => tr('Không vào được hội thoại nguồn hoặc hội thoại nhận trên Telegram'), sendAsCopy: true,
  },
  // ── The chat it goes to ─────────────────────────────────────────────────────
  {
    test: /SLOWMODE_MULTI_MSGS_DISABLED/,
    text: () => tr('Nhóm đang bật chế độ chậm, mỗi lần chỉ chuyển tiếp được 1 tin'), tryOneByOne: true,
  },
  { test: /CHAT_SEND_STICKERS_FORBIDDEN/, text: () => tr('Hội thoại này không cho gửi sticker'), tryOneByOne: true },
  { test: /CHAT_SEND_GIFS_FORBIDDEN/, text: () => tr('Hội thoại này không cho gửi GIF'), tryOneByOne: true },
  {
    test: /CHAT_SEND_\w+_FORBIDDEN|not enough rights to send/i,
    text: () => tr('Hội thoại này không cho gửi loại tin này'), tryOneByOne: true,
  },
  {
    test: /BROADCAST_PUBLIC_VOTERS_FORBIDDEN/,
    text: () => tr('Bình chọn hiện tên người chọn không chuyển tiếp vào kênh được'), tryOneByOne: true,
  },
  {
    test: /CHAT_WRITE_FORBIDDEN|CHAT_GUEST_SEND_FORBIDDEN|CHAT_RESTRICTED|CHAT_ADMIN_REQUIRED|USER_BANNED_IN_CHANNEL|need administrator rights|have no rights/i,
    text: () => tr('Bạn không có quyền gửi tin trong hội thoại này'),
  },
  { test: /TOPIC_CLOSED/, text: () => tr('Chủ đề đã đóng') },
  { test: /USER_IS_BLOCKED|blocked by the user/i, text: () => tr('Người này đã chặn tài khoản') },
  { test: /YOU_BLOCKED_USER/, text: () => tr('Tài khoản đang chặn người này. Bỏ chặn rồi thử lại.') },
  { test: /INPUT_USER_DEACTIVATED|user is deactivated/i, text: () => tr('Tài khoản Telegram này đã bị xoá') },
  { test: /can't initiate conversation/i, text: () => tr('Người này chưa nhắn cho bot nên bot chưa gửi được') },
  { test: /PRIVACY_PREMIUM_REQUIRED/, text: () => tr('Người này chỉ nhận tin từ tài khoản Telegram Premium') },
  { test: /ALLOW_PAYMENT_REQUIRED/, text: () => tr('Hội thoại này thu phí mỗi tin bằng sao Telegram. Hãy gửi trong app Telegram.') },
];

/**
 * @param raw what Telegram answered (error name or description), or the text of a failure without an answer
 * @param code MTProto error code or HTTP status; 0 = no answer
 * @param known sentence for an error that is not special to forwarding; it returns `raw` for one it does not know
 */
export function telegramForwardFailure(raw: string, code: number, known: (raw: string) => string = (text) => text): ForwardFailure {
  const refused = REFUSED_CODES.has(code);
  if (refused) {
    for (const refusal of REFUSALS) {
      const match = refusal.test.exec(raw);
      if (!match) continue;
      // The only numbers the patterns capture are waits
      const seconds = Number(match.slice(1).find(Boolean)) || 0;
      return {
        error: refusal.text(seconds),
        ...(refusal.sendAsCopy ? { sendAsCopy: true } : {}),
        ...(refusal.tryOneByOne ? { tryOneByOne: true } : {}),
        ...(seconds ? { retryAfter: seconds } : {}),
      };
    }
  }
  const error = known(raw) || tr('Không chuyển tiếp được tin nhắn Telegram');
  // A refusal nobody described yet: the content may still go out as a new message
  return refused ? { error, sendAsCopy: true } : { error };
}
