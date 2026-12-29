/**
 * Messages from zca-js `syncMessages` (Zalo Web's current "sync v2": the phone sends each conversation's messages as protobuf
 * batches, see MobileSyncService.runSyncV2) → the same message shape the phone-backup import saves.
 *
 * A sync v2 message carries the same fields as a `ChatContent` row of the phone backup (numeric MsgType, content, and a
 * meta block with attachments / quote / mentions / property / ttl, like BinNet), so it goes through the backup converter
 * (`toZaloMessage`). The difference: zca-js already turned every id into the account's own id (decryptGlobalID), so ids
 * are used as they are instead of the plain → noise (znoise) step.
 */
import type { SyncedConversation, SyncedMessage } from 'zca-js';
import {
    EXCLUDED_MOBILE_MSG_TYPES,
    ImportedZaloMessage,
    MOBILE_MSG_TYPES,
    PlainMessage,
    toZaloMessage,
} from './mobileMessageConverter';
import { ZprotoError } from './zprotoModule';
import { tr } from '../../../shared/i18n';

/** zca-js SyncDeviceStatus (the phone's state during a sync v2 request) */
export const V2_DEVICE = { Active: 1, Idle: 2, WaitingConfirm: 3, Confirmed: 4, BypassConfirmed: 5, UserReject: 6, UserCancel: 7, Busy: 8, LowStorage: 9, Logout: 10 } as const;

/** Name the phone shows for a sync v2 request (zca-js default: the browser of the Zalo Web session it imitates) */
export const V2_DEVICE_NAME = 'Chrome - Windows';

/** What the window says while the older way does the job of the new one. */
export const v2SwitchedNote = () => tr('Cách mới đang không chạy được nên Deplao đã tự chuyển sang Cách cũ.');

/**
 * The new way cannot read what Zalo or the phone sends now: the encryption module could not be used or failed on the data, or what
 * it gave back is not the expected format. Trying again changes nothing; the older way depends on none of it.
 */
function cannotRead(err: any, text: string): boolean {
    return err instanceof ZprotoError
        || /^ZSTD_/.test(String(err?.code ?? ''))
        || /libzproto|zstd|malformed sync data|did not send the keys/i.test(text);
}

/** zca-js errors of syncMessages (English) → what the user should do. `useBackup`: go on with the older way instead of failing. */
export function v2Failure(err: any): { message: string; cancelled?: boolean; useBackup?: boolean } {
    const code = Number(err?.code);
    const text = String(err?.message || err || '');
    if (cannotRead(err, text)) return { message: v2SwitchedNote(), useBackup: true };
    if (code === V2_DEVICE.UserReject || /rejected on the phone/i.test(text)) return { message: tr('Bạn đã từ chối đồng bộ trên điện thoại'), cancelled: true };
    if (code === V2_DEVICE.UserCancel || /cancelled on the phone/i.test(text)) return { message: tr('Đã huỷ đồng bộ trên điện thoại'), cancelled: true };
    if (code === V2_DEVICE.Busy || /busy syncing/i.test(text)) return { message: tr('Điện thoại đang đồng bộ với thiết bị khác, thử lại sau ít phút.') };
    if (code === V2_DEVICE.LowStorage || /enough storage/i.test(text)) return { message: tr('Điện thoại không đủ dung lượng trống để đồng bộ.') };
    if (code === V2_DEVICE.Logout || /logged out/i.test(text)) return { message: tr('Zalo trên điện thoại đã đăng xuất.') };
    if (/not confirmed on the phone in time/i.test(text)) return { message: tr('Hết thời gian chờ xác nhận trên điện thoại') };
    if (/did not answer|did not come back online/i.test(text)) {
        return { message: tr('Điện thoại không phản hồi. Mở Zalo trên điện thoại (có mạng) rồi thử lại.') };
    }
    if (/stopped sending/i.test(text)) return { message: tr('Điện thoại ngừng gửi dữ liệu giữa chừng. Giữ Zalo mở trên điện thoại rồi thử lại.') };
    if (/Listener is not connected|not started/i.test(text)) return { message: tr('Tài khoản chưa kết nối xong, thử lại sau ít giây.') };
    if (/refused the sync request/i.test(text)) {
        const detail = text.replace(/^.*refused the sync request:\s*/i, '');
        return { message: tr('Zalo từ chối yêu cầu đồng bộ ({{v1}}). Thử lại sau, hoặc chọn Cách cũ.', { v1: detail }) };
    }
    return { message: tr('Đồng bộ thất bại: {{v1}}', { v1: text }) };
}

const MOBILE_TYPE_OA = 15;
const MOBILE_TYPE_STICKER = 10;
const EXCLUDED = new Set(EXCLUDED_MOBILE_MSG_TYPES);

export interface SyncV2ConvertResult {
    messages: ImportedZaloMessage[];
    /** Unsupported type / sender Zalo could not resolve / broken content (Zalo PC drops these too) */
    skipped: number;
    /** Outside the chosen time range */
    outOfRange: number;
    /** msgType numbers that are not in the type table (logged to extend it) */
    unknownTypes: number[];
}

/** One sync v2 message → the backup importer's intermediate form; null = not imported. */
export function syncedMessageToPlain(message: SyncedMessage, unknownTypes?: Set<number>): PlainMessage | null {
    const mobileType = Number(message.msgType);
    if (EXCLUDED.has(mobileType)) return null;
    const msgType = MOBILE_MSG_TYPES[mobileType];
    if (!msgType) {
        unknownTypes?.add(mobileType);
        return null;
    }
    if (msgType === 'chat.delete') return null;
    // Same filter as the backup query (MsgStatus > 0): a status-less row is a draft / broken record on the phone
    if (!Number(message.status)) return null;
    if (!message.uidFrom) return null;

    const meta = message.meta;
    let attach: any;
    if (meta?.attachs && meta.attachs.length > 0) {
        if (mobileType === MOBILE_TYPE_OA) {
            attach = meta.attachs;
        } else {
            attach = { ...meta.attachs[0] };
            if (mobileType !== MOBILE_TYPE_STICKER) delete attach.catId;
        }
    }

    const globalMsgId = String(message.msgId || '');
    return {
        fromPlain: String(message.uidFrom),
        globalMsgId: globalMsgId === '0' ? '' : globalMsgId,
        cliMsgId: String(message.cliMsgId || ''),
        msgType,
        mobileType,
        text: typeof message.content === 'string' ? message.content : String(message.content ?? ''),
        ts: Number(message.ts) || 0,
        ttl: Number(meta?.ttl) || 0,
        attach,
        quote: meta?.quote as any,
        // @All is "-1" in sync v2 and -1 in the backup format
        mentions: meta?.mentions?.map((mention: any) => ({ ...mention, uid: mention.uid === '-1' ? -1 : mention.uid })) as any,
        property: meta?.property as any,
    };
}

/**
 * Messages of one synced conversation inside [fromTs, toTs] (0 = no limit) in Deplao's import shape.
 * `ownId`: the account's id; the conversation must have a resolved `threadId`.
 */
export function convertSyncedConversation(
    conversation: SyncedConversation,
    ownId: string,
    fromTs: number,
    toTs: number,
): SyncV2ConvertResult {
    const result: SyncV2ConvertResult = { messages: [], skipped: 0, outOfRange: 0, unknownTypes: [] };
    const threadId = conversation.threadId;
    if (!threadId) {
        result.skipped = conversation.messages.length;
        return result;
    }
    const isGroup = Number(conversation.type) === 1;
    const thread = { plainId: threadId, isGroup, noiseId: threadId };
    const unknownTypes = new Set<number>();
    for (const message of conversation.messages) {
        const ts = Number(message.ts) || 0;
        if ((fromTs && ts < fromTs) || (toTs && ts > toTs)) {
            result.outOfRange++;
            continue;
        }
        const plain = syncedMessageToPlain(message, unknownTypes);
        const converted = plain
            ? toZaloMessage(plain, { ownNoiseId: ownId, ownPlainId: ownId, thread, resolveUser: id => id || undefined })
            : null;
        if (converted) result.messages.push(converted);
        else result.skipped++;
    }
    result.unknownTypes = [...unknownTypes];
    return result;
}
