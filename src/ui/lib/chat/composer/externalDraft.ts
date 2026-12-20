/**
 * Drafts written from OUTSIDE the renderer (public API saveDraft / deleteDraft, MCP draft_reply, plugins). The main process saves
 * them to the DB and sends `db:draftChanged` ({ zaloId, threadId, content }; content '' = deleted). This file mirrors the change
 * into the chat store (the "unsent" preview in the conversation list, the text restored when the conversation opens) and tells the
 * open composer, which shows it at once unless that would replace what the person is typing (externalDraftTextForBox).
 *
 * The composer's own saves (chatStore.setDraft → ipc.db.upsertDraft) are never echoed back by main, so nothing here can fight the
 * person typing. Drafts stay on the machine that wrote them: the event is Boss-only in services/socket/relayChannels.ts.
 * Tested in src/__tests__/chat/composer/externalDraft.test.ts.
 */
import { useChatStore } from '@/store/chat/chatStore';
import { useEmployeeStore } from '@/store/employee/employeeStore';

/** Window event for the open composer: the draft of one conversation changed from outside. */
export const EXTERNAL_DRAFT_EVENT = 'composer:externalDraft';

/** Payload of the main → renderer event `db:draftChanged`. */
export interface DraftChangedPayload {
  zaloId?: string;
  threadId?: string;
  /** '' = the draft was deleted. */
  content?: string;
}

export interface ExternalDraftDetail {
  accountId: string;
  threadId: string;
  /** The new draft ('' = deleted). */
  content: string;
  /** What the store held just before this change ('' = nothing): the text the box still shows if the person has not typed since. */
  previous: string;
}

/** What one composer knows when an external draft arrives. */
export interface ExternalDraftView {
  /** The conversation this composer writes the draft of (the comments section of a channel post has its own draft thread id). */
  accountId: string | null | undefined;
  threadId: string | null | undefined;
  /** The text now in the box. */
  boxText: string;
  /** A sent message is being edited: the box holds that message's text, not a draft. */
  editing: boolean;
}

/** Text compared like the composer's own autosave does: line endings unified, zero-width spaces and outer blanks dropped. */
function comparable(text: string): string {
  return String(text || '').replace(/\r\n?/g, '\n').replace(/\u200B/g, '').trim();
}

/**
 * Whether the composer may swap its text for an external draft without losing anything the person typed: only when the box is empty or
 * still shows exactly the draft the store held before (nothing typed since it was restored or saved). Any other text is the person's
 * and stays: their next autosave writes it over the external draft.
 */
export function composerMayTakeExternalDraft(boxText: string, storedDraft: string): boolean {
  const box = comparable(boxText);
  return box === '' || box === comparable(storedDraft);
}

/**
 * The text this composer puts in its box for an external draft, or null to leave the box alone: another conversation, a message being
 * edited, text the person typed (composerMayTakeExternalDraft), or a box that already shows it. '' = clear the box (the draft was deleted).
 */
export function externalDraftTextForBox(detail: ExternalDraftDetail, view: ExternalDraftView): string | null {
  if (view.editing || detail.accountId !== view.accountId || detail.threadId !== view.threadId) return null;
  if (!composerMayTakeExternalDraft(view.boxText, detail.previous)) return null;
  const next = detail.content.trim();
  return comparable(view.boxText) === comparable(next) ? null : next;
}

/** `db:draftChanged` listener: mirror the draft into the chat store (no DB write: main already saved it) and tell the open composer. */
export function applyDraftChanged(payload: DraftChangedPayload | null | undefined): void {
  const accountId = String(payload?.zaloId ?? '');
  const threadId = String(payload?.threadId ?? '');
  const content = payload?.content;
  if (!accountId || !threadId || typeof content !== 'string') return;
  // The screen shows an employee workspace: this draft went into the DB of the machine's own workspace, not into the one on screen
  if (useEmployeeStore.getState().mode === 'employee') return;
  const chat = useChatStore.getState();
  const previous = chat.drafts[`${accountId}_${threadId}`] || '';
  chat.applyExternalDraft(accountId, threadId, content);
  window.dispatchEvent(new CustomEvent<ExternalDraftDetail>(EXTERNAL_DRAFT_EVENT, { detail: { accountId, threadId, content, previous } }));
}
