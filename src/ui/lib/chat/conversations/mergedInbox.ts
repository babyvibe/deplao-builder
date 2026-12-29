/**
 * The merged inbox ("Gộp tài khoản"): the conversations of several accounts as one list, newest first.
 *
 * Each account keeps its own part: its conversations that pass the filters, newest first, and its unread numbers. A part is only
 * worked out again when something of that account changed, and only the rows that are drawn are merged. The whole list of every
 * account used to be copied, sorted and filtered several times for each message of any of them, which with a hundred accounts held
 * the window for a third of a second per message.
 *
 * "Something changed" is told by identity: the stores replace a list or a set when they change it, never edit it in place.
 */
import type { ContactItem } from '@/store/chat/chatStore';
import { isMyDocumentsContact, myDocumentsThreadId } from '@/lib/chat/zalo/myDocuments';
import { isTelegramNonMember } from '@/lib/telegram/telegramMembership';
import { isUnrepliedConversation } from '../../../../shared/chat/replyState';
import { isTelegramProfileOnlyRow } from '../../../../shared/telegram/telegramConversationRows';
import { isFacebookProfileOnlyRow } from '../../../../shared/facebook/facebookConversationRows';
import { matchesRowFilters, withLiveRows, type ConversationListFilterState } from './conversationListFilters';

/** What the merged inbox needs from one account. */
export interface MergedAccount {
  accountId: string;
  /** Tells which conversation is its My Documents. */
  account: Parameters<typeof isMyDocumentsContact>[1];
  /** The conversations loaded so far. */
  loaded: ReadonlyArray<ContactItem>;
  /** The database's answer to the filters that are on; null = the loaded conversations are filtered instead. */
  fromDatabase: ReadonlyArray<ContactItem> | null;
  /** Conversations read by id: My Documents is often on a page that is not loaded yet. */
  readById: ReadonlyArray<ContactItem>;
  /** The "Khác (lưu trữ)" (archived) folder. */
  others: ReadonlySet<string>;
  /** Hidden on Zalo with a PIN: never counted, and not listed while the account is locked. */
  hidden: ReadonlySet<string>;
  hiddenLocked: boolean;
}

/** The filters that are on. The same object as long as they do not change. */
export interface MergedView {
  filters: Pick<ConversationListFilterState, 'filter' | 'contactType' | 'mentionsOnly' | 'adsOnly' | 'dateRange' | 'channel'>;
  /** The rows can answer the filters by themselves (rowsAnswerFilters). */
  rowsAnswer: boolean;
  /** A search also finds the people saved only for their name and picture. */
  searching: boolean;
  /** The label filter of one account (labelFilterOf); null = labels are not filtered. */
  labelsOf: ((accountId: string) => (row: ContactItem) => boolean) | null;
}

export interface MergedInboxRequest {
  accounts: ReadonlyArray<MergedAccount>;
  view: MergedView;
  /** The account picked on the left: only its conversations, with its own My Documents row. */
  onlyAccount: string | null;
  /** Unsent texts and when they were written, by `<account>_<conversation>`. */
  drafts: Readonly<Record<string, string>>;
  draftTimes: Readonly<Record<string, number>>;
  /** The open conversation: its draft is in the composer, so it does not move up the list. */
  openThreadId: string | null;
  /** Rows to draw; the others are only counted. */
  limit: number;
}

export interface MergedInbox {
  /** The first `limit` rows: My Documents (when one account is picked), conversations with a draft, then newest first. */
  rows: ContactItem[];
  /** Every row that passes the filters. */
  total: number;
  /** Conversations with unread messages, and those among them in "Khác (lưu trữ)", in the loaded lists. */
  unread: number;
  othersUnread: number;
  /** The My Documents conversation of each account that has one loaded. */
  myDocuments: Map<string, ContactItem>;
}

/** A row that stands above the others. */
interface TopRow {
  row: ContactItem;
  myDocuments: boolean;
  /** When its draft was written; undefined = no draft. */
  draftAt: number | undefined;
}

interface AccountPart {
  input: MergedAccount;
  view: MergedView;
  drafts: ReadonlyMap<string, number>;
  top: TopRow[];
  /** Newest first. */
  rest: ContactItem[];
  unread: number;
  othersUnread: number;
  myDocuments: ContactItem | null;
}

const NO_DRAFTS: ReadonlyMap<string, number> = new Map();

const timeOf = (row: ContactItem): number => Number(row.last_message_time) || 0;

function compareTop(a: TopRow, b: TopRow): number {
  if (a.myDocuments !== b.myDocuments) return a.myDocuments ? -1 : 1;
  if ((a.draftAt === undefined) !== (b.draftAt === undefined)) return a.draftAt === undefined ? 1 : -1;
  if (a.draftAt !== undefined && b.draftAt !== undefined) return b.draftAt - a.draftAt;
  return timeOf(b.row) - timeOf(a.row);
}

/** The drafts of each account: conversation → when it was written. */
function draftsByAccount({ accounts, drafts, draftTimes, openThreadId }: MergedInboxRequest): Map<string, Map<string, number>> {
  const byAccount = new Map<string, Map<string, number>>();
  const merged = new Set(accounts.map((account) => account.accountId));
  for (const key of Object.keys(drafts)) {
    if (!drafts[key]) continue;
    // Account ids can have a "_" of their own (wa_<phone>): the account is the part in front that is one of the merged accounts
    for (let at = key.indexOf('_'); at > 0; at = key.indexOf('_', at + 1)) {
      const accountId = key.slice(0, at);
      if (!merged.has(accountId)) continue;
      const contactId = key.slice(at + 1);
      if (contactId !== openThreadId) {
        const own = byAccount.get(accountId) || new Map<string, number>();
        byAccount.set(accountId, own.set(contactId, draftTimes[key] || 0));
      }
      break;
    }
  }
  return byAccount;
}

function sameDrafts(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [contactId, writtenAt] of a) if (b.get(contactId) !== writtenAt) return false;
  return true;
}

function sameInput(a: MergedAccount, b: MergedAccount): boolean {
  return a.account === b.account && a.loaded === b.loaded && a.fromDatabase === b.fromDatabase && a.readById === b.readById
    && a.others === b.others && a.hidden === b.hidden && a.hiddenLocked === b.hiddenLocked;
}

/** The part of one account: one pass over its conversations. */
function workOutPart(input: MergedAccount, view: MergedView, drafts: ReadonlyMap<string, number>): AccountPart {
  const { accountId, account, loaded, others, hidden, hiddenLocked } = input;
  const extras = input.readById.filter((row) => isMyDocumentsContact(row, account) && !loaded.some((c) => c.contact_id === row.contact_id));
  const known = extras.length > 0 ? [...loaded, ...extras] : loaded;

  const part: AccountPart = { input, view, drafts, top: [], rest: [], unread: 0, othersUnread: 0, myDocuments: null };
  const myDocumentsId = myDocumentsThreadId(account);
  for (const row of known) {
    if (!part.myDocuments && (myDocumentsId ? row.contact_id === myDocumentsId : isMyDocumentsContact(row, account))) part.myDocuments = row;
    if (!(row.unread_count > 0) || hidden.has(row.contact_id)) continue;
    if (!others.has(row.contact_id)) part.unread += 1;
    // Groups the account left never update: their old unread messages do not call for attention
    else if (!isTelegramNonMember(row)) part.othersUnread += 1;
  }

  const { filters } = view;
  const hasLabel = view.labelsOf?.(accountId);
  for (const row of input.fromDatabase ? withLiveRows(input.fromDatabase, loaded, view.rowsAnswer) : known) {
    if (others.has(row.contact_id) !== (filters.filter === 'others')) continue;
    if (hiddenLocked && hidden.has(row.contact_id)) continue;
    // People saved only for their name and picture are not conversations
    if (!view.searching && (isTelegramProfileOnlyRow(row) || isFacebookProfileOnlyRow(row))) continue;
    if (!matchesRowFilters(row, filters)) continue;
    if (filters.filter === 'unreplied' && !isUnrepliedConversation(row)) continue;
    if (hasLabel && !hasLabel(row)) continue;
    const myDocuments = isMyDocumentsContact(row, account);
    const draftAt = drafts.get(row.contact_id);
    if (myDocuments || draftAt !== undefined) part.top.push({ row, myDocuments, draftAt });
    else part.rest.push(row);
  }
  part.rest.sort((a, b) => timeOf(b) - timeOf(a));
  return part;
}

/**
 * Puts the newest rows of several lists behind `rows` until there are `limit` of them. Every list is newest first already; at the
 * same time the earlier list goes first. The lists wait in a heap (the one with the newest next row on top), so a step looks at a
 * few lists, not at all of them.
 */
export function appendNewest(rows: ContactItem[], lists: ReadonlyArray<ReadonlyArray<ContactItem>>, limit: number): void {
  const heap: Array<{ list: ReadonlyArray<ContactItem>; order: number; at: number; time: number }> = [];
  lists.forEach((list, order) => { if (list.length > 0) heap.push({ list, order, at: 0, time: timeOf(list[0]) }); });
  const before = (a: number, b: number) => heap[a].time > heap[b].time || (heap[a].time === heap[b].time && heap[a].order < heap[b].order);
  const sink = (start: number) => {
    for (let at = start; ;) {
      let first = at;
      const left = 2 * at + 1;
      if (left < heap.length && before(left, first)) first = left;
      if (left + 1 < heap.length && before(left + 1, first)) first = left + 1;
      if (first === at) return;
      [heap[at], heap[first]] = [heap[first], heap[at]];
      at = first;
    }
  };
  for (let at = (heap.length >> 1) - 1; at >= 0; at -= 1) sink(at);
  while (heap.length > 0 && rows.length < limit) {
    const next = heap[0];
    rows.push(next.list[next.at]);
    next.at += 1;
    if (next.at < next.list.length) {
      next.time = timeOf(next.list[next.at]);
    } else {
      const last = heap.pop()!;
      if (heap.length === 0) return;
      heap[0] = last;
    }
    sink(0);
  }
}

export interface MergedInboxMemory {
  /** The list as it is now; accounts that did not change since the last call are not looked at again. */
  build(request: MergedInboxRequest): MergedInbox;
  /** The merged inbox was closed: let go of the lists. */
  clear(): void;
}

export function createMergedInbox(): MergedInboxMemory {
  let parts = new Map<string, AccountPart>();
  return {
    build(request) {
      const { accounts, view, onlyAccount, limit } = request;
      const drafts = draftsByAccount(request);
      const next = new Map<string, AccountPart>();
      for (const input of accounts) {
        const own = drafts.get(input.accountId) || NO_DRAFTS;
        const known = parts.get(input.accountId);
        next.set(input.accountId, known && known.view === view && sameInput(known.input, input) && sameDrafts(known.drafts, own)
          ? known
          : workOutPart(input, view, own));
      }
      parts = next; // Accounts that are no longer merged are forgotten here

      const inbox: MergedInbox = { rows: [], total: 0, unread: 0, othersUnread: 0, myDocuments: new Map() };
      const top: TopRow[] = [];
      const rest: ContactItem[][] = [];
      for (const [accountId, part] of parts) {
        if (part.myDocuments) inbox.myDocuments.set(accountId, part.myDocuments);
        if (onlyAccount && accountId !== onlyAccount) continue;
        inbox.unread += part.unread;
        inbox.othersUnread += part.othersUnread;
        // Without a picked account the My Documents of all accounts share one row, drawn apart (MyDocumentsPanel)
        for (const row of part.top) if (onlyAccount || !row.myDocuments) top.push(row);
        rest.push(part.rest);
        inbox.total += part.rest.length;
      }
      inbox.total += top.length;
      inbox.rows = top.sort(compareTop).slice(0, limit).map(({ row }) => row);
      appendNewest(inbox.rows, rest, limit);
      return inbox;
    },
    clear() {
      if (parts.size > 0) parts = new Map();
    },
  };
}
