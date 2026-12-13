/**
 * Entry point of WhatsApp ingest: every bridge event of an account reaches handleWhatsAppEvent through the account's
 * EventPipeline (WhatsAppService), one at a time in arrival order. Session events (status, bans, logout) are handled by
 * WhatsAppService first; here they only teach ingest the account's own LID (connected / pairSuccess carry it).
 *
 * Data lands in the shared tables like personal Telegram (contacts / messages with channel 'whatsapp') and goes out on the
 * shared events (event:message, event:messageEdited, event:messagesDeleted, event:telegramReaction, event:receipt,
 * event:typing...). WhatsApp-only events use 'wa:event' (emitWaEvent, always with accountId).
 */
import type { BridgeEvent } from '../../bridges';
import { normalizeWaJid } from '../../../shared/whatsapp/jid';
import { conversationExists, handleAbout, handleBlocklist, handleContact, handleLidMapping, handlePicture, handlePushName } from '../contacts/waContacts';
import { personId, setSelfIdentity } from '../contacts/waIdentity';
import { scheduleWaProfileSync } from '../contacts/waProfileSync';
import { handleGroupInfo, handleJoinedGroup, handleNewsletterJoin, handleNewsletterLeave, handleNewsletterMute } from '../groups/waGroups';
import { handleHistoryBatch, handleHistoryProgress } from '../history/waHistory';
import { handleMediaRetry } from '../media/waMedia';
import { handleChatState, handlePresence, handleReceipt, handleTyping } from '../read/waRead';
import { tr } from '../../../shared/i18n';
import { safeEmitWa, waDeps, waWarn } from './waIngestDeps';
import {
  handleMessageEdit, handleMessageRevoke, handleNewsletterLive, handlePollVote, handleReaction, handleUndecryptable,
  saveWaMessage, saveWaSystemLine,
} from './waMessages';

/** Delay between "connected" and the name / picture sync (the app state with the address book arrives right after connecting). */
export const WA_PROFILE_SYNC_AFTER_CONNECT_MS = 20_000;

export async function handleWhatsAppEvent(accountId: string, event: BridgeEvent): Promise<void> {
  const data: any = event?.data ?? {};
  try {
    switch (event?.type) {
      case 'connected':
        setSelfIdentity(accountId, data);
        // Address-book names, own name / picture and conversation pictures, once the first app state sync had time to land
        scheduleWaProfileSync(accountId, WA_PROFILE_SYNC_AFTER_CONNECT_MS);
        return;
      case 'pairSuccess':
        setSelfIdentity(accountId, data);
        return;
      case 'message':
        saveWaMessage(accountId, data);
        return;
      case 'messageEdit': handleMessageEdit(accountId, data); return;
      case 'messageRevoke': handleMessageRevoke(accountId, data); return;
      case 'reaction': handleReaction(accountId, data); return;
      case 'pollVote': handlePollVote(accountId, data); return;
      case 'undecryptable': handleUndecryptable(accountId, data); return;
      case 'receipt': handleReceipt(accountId, data); return;
      case 'typing': handleTyping(accountId, data); return;
      case 'presence': handlePresence(accountId, data); return;
      case 'chatState': handleChatState(accountId, data); return;
      case 'historyBatch': await handleHistoryBatch(accountId, data); return;
      case 'historyProgress': handleHistoryProgress(accountId, data); return;
      case 'lidMapping': handleLidMapping(accountId, data); return;
      case 'contact': handleContact(accountId, data); return;
      case 'pushName': handlePushName(accountId, data); return;
      case 'picture': handlePicture(accountId, data); return;
      case 'about': handleAbout(accountId, data); return;
      case 'blocklist': handleBlocklist(accountId, data); return;
      case 'privacy': safeEmitWa('privacy', accountId, { accountId, ...data }); return;
      case 'identityChange': handleIdentityChange(accountId, data); return;
      case 'groupInfo': handleGroupInfo(accountId, data); return;
      case 'joinedGroup': handleJoinedGroup(accountId, data); return;
      case 'newsletterLive': handleNewsletterLive(accountId, data); return;
      case 'newsletterJoin': handleNewsletterJoin(accountId, data); return;
      case 'newsletterLeave': handleNewsletterLeave(accountId, data); return;
      case 'newsletterMute': handleNewsletterMute(accountId, data); return;
      case 'mediaRetry': handleMediaRetry(accountId, data); return;
      case 'call': safeEmitWa('call', accountId, { accountId, ...data }); return;
      default:
        return;
    }
  } catch (err: any) {
    waWarn(`${accountId}: ${event?.type} failed: ${err?.message || err}`);
  }
}

/** "Security code changed" line in the person's conversation (only when that conversation exists). */
function handleIdentityChange(accountId: string, data: any): void {
  const id = personId(accountId, data?.jid, data?.lid, data?.phone);
  if (!id || !conversationExists(accountId, id) || data?.implicit) return;
  const ts = Number(data.timestamp) || waDeps().now();
  saveWaSystemLine(accountId, id, `wa_sys_identity_${normalizeWaJid(id).split('@')[0]}_${ts}`, tr('Mã bảo mật đã thay đổi'), ts,
    { kind: 'identityChange', data: {} });
}

// Re-exports for the IPC / adapter side (W3) and tests.
export { saveWaMessage } from './waMessages';
export { downloadWaMessageMedia } from '../media/waMedia';
export { loadWaMoreHistory, waHistoryFullKey, WA_HISTORY_FULL_DEFAULT_KEY } from '../history/waHistory';
export { markWaChatRead } from '../read/waRead';
