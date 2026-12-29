/**
 * Conversations that are comments under a post (Facebook Page), kept beside the chats (pure, main + renderer):
 * contacts.contact_type = 'comment'. They are public and belong to a post. The person behind one is no contact of the
 * shop yet, so CRM, campaigns and people counts leave these rows out.
 */
export const COMMENT_CHAT_TYPE = 'comment';

export const isCommentChat = (contact: { contact_type?: unknown } | null | undefined): boolean => contact?.contact_type === COMMENT_CHAT_TYPE;

/** SQL condition that leaves them out. `column`: contact_type, with the name of its table where the query has several. */
export const notCommentChatSql = (column = 'contact_type'): string => `COALESCE(${column}, '') != '${COMMENT_CHAT_TYPE}'`;
