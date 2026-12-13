/**
 * Entry point of Instagram ingest: every bridge event of an account reaches handleInstagramEvent through the account's
 * EventPipeline (InstagramService), one at a time in arrival order. The seq id is saved only after this handler
 * resolved for every event before it, so a handler resolves only once its data is stored (background work such as
 * media downloads, the first history walk or gap fills is started, never awaited).
 *
 * Session events (state, seqId, status, connected, disconnected, authError, checkpoint, loggedOut) are handled by
 * InstagramService and never reach this handler. `resnapshotRequired` arrives here too (InstagramService also raises
 * the mailbox reload flag, consumed here).
 *
 * Data lands in the shared contacts / messages tables (channel 'instagram') with the personal Telegram events.
 */
import type { BridgeEvent } from '../../bridges/BridgeProcess';
import type { IgThread } from '../../../models/instagram';
import { igDeps, igLog, igWarn, requireDb, safeEmitIg } from './igIngestDeps';
import { ensureIgTables, igSyncState } from './igSchema';
import { saveIgMessage, type IgMessageSource } from './igMessageStore';
import { applyIgEdit, applyIgPinMessage, applyIgReaction, applyIgUnsend } from './igMessageUpdates';
import type { IgWireMessage } from './igMessageMap';
import {
  applyIgPin, applyIgThread, applyIgThreadDelete, applyIgThreadFolder, applyIgThreadMute,
} from '../contacts/igConversations';
import { applyIgGroupEvent } from '../groups/igGroups';
import { applyIgMarkRead, applyIgMarkUnread, applyIgReadReceipt, emitIgTyping } from '../read/igReadState';
import { importIgMailboxBatch, importIgMessagesBatch, reloadIgMailbox } from '../history/igHistory';

export { saveIgMessage } from './igMessageStore';
export { mapIgMessage, IG_SHARE_MSG_TYPE } from './igMessageMap';

const GROUP_EVENTS = new Set(['groupName', 'groupImage', 'groupJoin', 'groupLeave', 'adminChange']);
const unknownTypes = new Set<string>();
/** No mailbox within this time after resnapshotRequired: ask for it. */
const RESNAPSHOT_RELOAD_MS = 30_000;

function messageSource(value: unknown): IgMessageSource {
  return value === 'catchup' || value === 'backfill' ? value : 'live';
}

export async function handleInstagramEvent(accountId: string, event: BridgeEvent): Promise<void> {
  if (!event || typeof event.type !== 'string') return;
  const data: any = event.data ?? {};
  const db = requireDb();
  ensureIgTables(db);

  switch (event.type) {
    case 'message':
    case 'adminMessage': {
      const msg = data.message as IgWireMessage | undefined;
      if (msg) saveIgMessage(db, accountId, msg, messageSource(data.source));
      return;
    }
    case 'messageEdit':
      applyIgEdit(db, accountId, data);
      return;
    case 'messageDelete':
      applyIgUnsend(db, accountId, data);
      return;
    case 'reaction':
      applyIgReaction(db, accountId, false, data);
      return;
    case 'reactionDelete':
      applyIgReaction(db, accountId, true, data);
      return;
    case 'pinMessage':
      applyIgPinMessage(db, accountId, data);
      return;
    case 'typing':
      emitIgTyping(accountId, data);
      return;
    case 'readReceipt':
      applyIgReadReceipt(db, accountId, data);
      return;
    case 'markRead':
      applyIgMarkRead(db, accountId, String(data.threadId || ''), Number(data.timestamp) || 0);
      return;
    case 'markUnread':
      applyIgMarkUnread(db, accountId, String(data.threadId || ''), data.markedUnread !== false);
      return;
    case 'threadDelete':
      applyIgThreadDelete(db, accountId, String(data.threadId || ''));
      return;
    case 'threadPin':
      applyIgPin(db, accountId, String(data.threadId || ''), !!data.pinned);
      return;
    case 'threadMute':
      applyIgThreadMute(db, accountId, String(data.threadId || ''), Number(data.mutedUntil) || 0);
      return;
    case 'threadFolder':
      applyIgThreadFolder(db, accountId, String(data.threadId || ''), data.folder);
      return;
    case 'threadResync': {
      const thread = data.thread as IgThread | undefined;
      if (!thread?.threadId) return;
      const { created } = applyIgThread(db, accountId, thread, { freshUnread: true });
      safeEmitIg('threadUpdated', accountId, { threadId: thread.threadId, created });
      return;
    }
    case 'backfillBatch':
      if (data.kind === 'mailbox') await importIgMailboxBatch(accountId, data);
      else if (data.kind === 'messages') await importIgMessagesBatch(accountId, data);
      return;
    case 'backfillProgress':
      safeEmitIg('backfillProgress', accountId, data);
      return;
    case 'resnapshotRequired':
      onResnapshot(accountId);
      return;
    default:
      if (GROUP_EVENTS.has(event.type)) {
        applyIgGroupEvent(db, accountId, event.type, data);
        return;
      }
      if (!unknownTypes.has(event.type)) {
        unknownTypes.add(event.type);
        igLog(`event ${event.type} not handled`);
      }
  }
}

/**
 * The bridge dropped its seq id and reloads the inbox itself: that mailbox event fills the conversations whose newest
 * message is missing. When no mailbox comes, Deplao asks for it.
 */
function onResnapshot(accountId: string): void {
  try {
    /* eslint-disable-next-line @typescript-eslint/no-var-requires */
    const { peekInstagramService } = require('../InstagramService') as typeof import('../InstagramService');
    peekInstagramService()?.consumeMailboxReload(accountId);
  } catch { /* tests: no service */ }
  const db = requireDb();
  const before = igSyncState(db, accountId).mailboxAt;
  const timer = setTimeout(() => {
    try {
      if (igSyncState(requireDb(), accountId).mailboxAt === before) void reloadIgMailbox(accountId);
    } catch (err: any) {
      igWarn(`resnapshot reload check failed: ${err?.message || err}`);
    }
  }, RESNAPSHOT_RELOAD_MS);
  (timer as any).unref?.();
  safeEmitIg('resnapshot', accountId, { at: igDeps().now() });
}
