/**
 * logChats.ts: the conversation behind a row of the activity log, and what the AI agent said there. The log keeps ids only; the
 * name and the text are read from the chat each time the log is listed, so a recalled or deleted message is not shown again, and
 * nothing of a conversation hidden with a PIN is.
 */
import type { McpLogChat, McpToolCallLog } from '../../../shared/mcp/types';

/** Enough for one or two lines; a picture keeps its details as JSON in the content, so the cut stays far above a normal text. */
const MAX_FIELD_CHARS = 8000;

/** The part of DatabaseService this needs. */
export interface LogChatSource {
    getContactById(ownerId: string, contactId: string): any;
    getMessageById(ownerId: string, msgId: string, threadId?: string): any;
}

function database(): LogChatSource {
    return (require('../../database/DatabaseService').default as typeof import('../../database/DatabaseService').default).getInstance();
}

const field = (value: unknown): string => (value === null || value === undefined ? '' : String(value).slice(0, MAX_FIELD_CHARS));

function readChat(source: LogChatSource, accountId: string, threadId: string): McpLogChat | null {
    const contact = source.getContactById(accountId, threadId);
    if (!contact) return null;
    const hidden = Number(contact.zalo_hidden) === 1;
    return {
        name: hidden ? null : String(contact.alias || contact.display_name || '') || null,
        isGroup: contact.contact_type === 'group',
        hidden,
        message: null,
    };
}

export function withChats(logs: McpToolCallLog[], source: LogChatSource = database()): McpToolCallLog[] {
    const chats = new Map<string, McpLogChat | null>();
    return logs.map(log => {
        const { accountId, threadId, messageId } = log;
        if (!accountId || !threadId) return log;
        try {
            const key = `${accountId}\n${threadId}`;
            if (!chats.has(key)) chats.set(key, readChat(source, accountId, threadId));
            const chat = chats.get(key);
            if (!chat) return log;
            const row = messageId && !chat.hidden ? source.getMessageById(accountId, messageId, threadId) : null;
            const message = row ? {
                msg_type: field(row.msg_type), content: field(row.content), attachments: field(row.attachments),
                channel: field(row.channel), is_recalled: Number(row.is_recalled) === 1 ? 1 : 0,
            } : null;
            return { ...log, chat: { ...chat, message } };
        } catch {
            // The row is still worth showing without its conversation.
            return log;
        }
    });
}
