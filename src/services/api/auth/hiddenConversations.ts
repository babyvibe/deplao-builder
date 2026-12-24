/**
 * Conversations hidden with a PIN on Zalo (contacts.zalo_hidden) and AI agents.
 *
 * The owner hid them so nobody reads them without the PIN, and what an agent reads leaves this machine. So a call of an MCP
 * connection never gets one in a list (the routes pass `excludeHidden`) and never reads or writes one by its id (checked
 * here, once, before every handler). API keys, plugins and employees work as before.
 */
import { ApiError, type ApiContext } from '../types';
import { tr } from '../../../shared/i18n';

/** True when the lists answered to this caller leave the hidden conversations out. */
export function hidesPinChats(ctx: Pick<ApiContext, 'principal'>): boolean {
    return ctx.principal.kind === 'mcp';
}

/** The conversation a request names: in its path, or as the conversation to search in. */
function conversationOf(ctx: Pick<ApiContext, 'params' | 'query'>): string {
    const p = ctx.params || {};
    return String(p.threadId ?? p.contactId ?? p.groupId ?? p.userId ?? ctx.query?.thread_id ?? '');
}

/** Refuses a request of an AI agent about a hidden conversation. Runs before the handler of the route. */
export async function requireVisibleConversation(ctx: ApiContext): Promise<void> {
    if (!hidesPinChats(ctx)) return;
    const contactId = conversationOf(ctx);
    if (!ctx.params?.accountId || !contactId) return;
    const acc = await ctx.account(ctx.params.accountId);
    const res = await ctx.call('db:getContactById', { zaloId: acc.id, contactId });
    if (Number(res?.contact?.zalo_hidden) === 1) {
        throw new ApiError(403, 'CONVERSATION_HIDDEN', tr('Hội thoại này đang ẩn bằng mã PIN trên Zalo nên AI Agent không đọc và không nhắn được'));
    }
}
