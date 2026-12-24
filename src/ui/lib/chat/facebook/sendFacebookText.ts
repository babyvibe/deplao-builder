/**
 * Sends a text message to a Facebook conversation from outside the composer (postback / quick-reply button of a Page template message).
 *
 * The LightSpeed library has no postback command: the Page receives the button's name as a message (as it shows in the Messenger chat window), not the button's hidden payload.
 */
import { sendTextNow } from '@/lib/chat/send/sendTextNow';

export function sendFacebookText(input: { accountId: string; threadId: string; threadType?: number; text: string }): boolean {
  return sendTextNow({ ...input, channel: 'facebook' });
}
