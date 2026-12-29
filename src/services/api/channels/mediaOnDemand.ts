/**
 * Files WhatsApp and Instagram bring to this machine only when somebody opens them (videos, documents, photos of an imported
 * history). The media route of the API, and so get_attachment of the MCP server, asks for them with the download of the chat
 * window and waits. Used by the fetchMedia hook of the channel modules.
 */
import { tr } from '../../../shared/i18n';
import { isViewOnce } from '../../workflow/forwardSource';
import { ApiError, type AccountInfo, type ApiContext } from '../types';
import { requireOnline } from './ChannelActions';

/** What the download answers when it fails → API error. MEDIA_RETRY_PENDING: the phone was asked to upload the file again. */
const RESULT_CODES: Record<string, [number, string]> = { NOT_FOUND: [404, 'NOT_FOUND'], MEDIA_RETRY_PENDING: [409, 'MEDIA_PENDING'] };

/** Path of the file once it is here. `index` = its place in the message, left out when a message holds one file. */
export async function fetchOnDemand(
    ctx: ApiContext, acc: AccountInfo, channel: 'wa:downloadMedia' | 'ig:downloadMedia', row: any, index?: number,
): Promise<string> {
    // Meant for one look by the person in front of the app: a program does not open it
    if (isViewOnce(row)) throw new ApiError(422, 'CHANNEL_UNSUPPORTED', tr('Ảnh / video xem một lần chỉ mở được trong Deplao'));
    requireOnline(acc);
    const file = await ctx.call(channel, {
        accountId: acc.id, threadId: String(row.thread_id), msgId: String(row.msg_id), ...(index === undefined ? {} : { index }),
    }, { timeoutMs: 300_000, codeMap: RESULT_CODES });
    return String(file?.localPath || '');
}
