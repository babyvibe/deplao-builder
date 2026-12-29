/**
 * Jumps to a message of a conversation: at once when the chat window shows that conversation, otherwise as soon as it has loaded
 * (window/hooks/useJumpToMessage). Open the conversation with openConversation / app.openThread as well: this only asks for the jump.
 *
 * The chat window is only there on the chat page. A request from another page (the calendar, the log of the AI agents) is kept here
 * until the window appears; the window event alone went unheard there.
 */
import { resolveMovedThread } from '../conversations/movedThreadIds';

export interface JumpRequest {
  accountId: string;
  threadId: string;
  messageId: string;
  /** When it was asked (epoch ms). */
  at: number;
}

/** A conversation that takes longer than this to open: the person has moved on, no jump. */
export const JUMP_WAIT_MS = 20_000;

let waiting: JumpRequest | null = null;

export function jumpToMessage(target: { accountId: string; threadId: string; messageId: string }): void {
  const threadId = resolveMovedThread(target.accountId, target.threadId);
  const detail = { accountId: target.accountId, threadId, messageId: String(target.messageId) };
  waiting = { ...detail, at: Date.now() };
  window.dispatchEvent(new CustomEvent('chat:jumpToMessage', { detail }));
}

/** The chat window takes the request over (once); null when there is none, or it is too old. */
export function takeWaitingJump(now = Date.now()): JumpRequest | null {
  const request = waiting;
  waiting = null;
  return request && now - request.at <= JUMP_WAIT_MS ? request : null;
}
