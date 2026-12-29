/**
 * accounts.ts: general tools (docs/mcp/tools.md §3.1). Calls: listAccounts, getUnreadCount.
 */
import { z } from 'zod';
import { tr } from '../../../shared/i18n';
import { channelName, finish, formatLocalTime, nowLine, renderSections } from '../present';
import { defineTool } from './defineTool';
import { mapLimit } from './apiCaller';
import { FANOUT, READ_ANNOTATIONS, api, bestEffort } from './support';

const listAccountsInput = z.object({
    include_offline: z.boolean().default(true).describe('Also list accounts that are offline right now. Default true.'),
});

const listAccountsOutput = z.object({
    now: z.string().describe('Current local time of the machine running Deplao'),
    accounts: z.array(z.object({
        account_id: z.string(),
        name: z.string(),
        channel: z.string().describe('zalo, facebook (Messenger), telegram_user, telegram_bot, whatsapp, instagram or facebook_page'),
        online: z.boolean(),
        unread_count: z.number().int().optional().describe('Unread messages of the account (absent when it could not be read)'),
        phone: z.string().optional(),
    })),
});

export const listAccountsTool = defineTool({
    name: 'list_accounts',
    title: () => tr('Xem tài khoản'),
    description:
        'List the messaging accounts this connection may use (Zalo, Facebook Messenger, Facebook Pages, Telegram, WhatsApp, Instagram) with channel, '
        + 'online status and unread count. Call this first to get account_id values.',
    toolset: 'general',
    access: 'read',
    scopes: ['accounts:read'],
    annotations: READ_ANNOTATIONS,
    input: listAccountsInput,
    output: listAccountsOutput,
    async run(args, ctx) {
        const rows: any[] = await api(ctx, 'listAccounts', args.include_offline ? {} : { query: { online: true } });
        const accounts = (Array.isArray(rows) ? rows : []).filter(row => row && row.id);

        // Unread counts are a nicety: an account whose count cannot be read is still listed.
        const unread = await mapLimit(accounts, FANOUT, async row => {
            const res = await bestEffort(ctx, api<{ total?: number }>(ctx, 'getUnreadCount', { params: { accountId: String(row.id) } }));
            return res && Number.isFinite(Number(res.total)) ? Number(res.total) : undefined;
        });

        const items = accounts.map((row, i) => ({
            account_id: String(row.id),
            name: String(row.display_name || row.phone || row.id),
            channel: String(row.channel || ''),
            online: !!row.online,
            ...(unread[i] !== undefined ? { unread_count: unread[i] as number } : {}),
            ...(row.phone ? { phone: String(row.phone) } : {}),
        }));

        const lines = items.map(item => [
            item.name,
            channelName(item.channel),
            item.online ? 'online' : 'offline',
            ...(item.unread_count !== undefined ? [`${item.unread_count} unread`] : []),
            `account_id=${item.account_id}`,
        ].join(' \u00b7 '));

        const online = items.filter(item => item.online).length;
        const text = renderSections([
            nowLine(ctx.now()),
            items.length === 0
                ? 'No accounts are available to this connection.'
                : `${items.length} account${items.length === 1 ? '' : 's'} (${online} online). Use account_id in the other tools.`,
            ...lines,
        ]);
        return finish({ text, data: { now: formatLocalTime(ctx.now()), accounts: items } });
    },
});
