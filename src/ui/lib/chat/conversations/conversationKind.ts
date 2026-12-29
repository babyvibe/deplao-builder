import { isCommentChat } from '../../../../shared/chat/commentChat';
import { isWaNewsletterJid } from '../../../../shared/whatsapp/jid';

/** What a conversation is: a chat with one person (or a bot), a group, the comments of a customer under a post, or a channel that posts to its followers. */
export type ConversationKind = 'person' | 'group' | 'comment' | 'channel';

export function conversationKind(contact: {
  contact_id?: string | null; contact_type?: string | null; telegram_peer_type?: string | null;
}): ConversationKind {
  if (isCommentChat(contact)) return 'comment';
  // Telegram and WhatsApp channels are stored as groups
  if (contact.telegram_peer_type === 'channel' || isWaNewsletterJid(contact.contact_id)) return 'channel';
  return contact.contact_type === 'group' ? 'group' : 'person';
}
