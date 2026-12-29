/**
 * Conversation list filters: the All / Unread / Labels tabs + the ⋮ menu (Other (archived), Not replied, date range, Has notes,
 * channel).
 *
 * "Tất cả" (All) = the full list: lit only when no filter is on, clicking it clears them all. Previously the tab only changed `filter`:
 * the date / channel filters stayed while the "Tất cả" tab still looked lit, so clicking "Tất cả" seemed to do nothing. Every filter of the
 * ⋮ menu that is on now shows as a label with ✕ under the tab bar (the channel filter used to show nothing).
 */

import { isAdChat } from '../../../../shared/chat/adChat';
import { isCommentChat } from '../../../../shared/chat/commentChat';
import { inConversationDateRange, localDayEnd, localDayStart } from './conversationDateRange';

export type ConversationListTab = 'all' | 'unread' | 'unreplied' | 'others' | 'label';

/** Conversation type filter in the ⋮ menu: all, 1:1 ('user'), group ('group'), or comments under the posts of a Page ('comment'). */
export type ConversationContactTypeFilter = 'all' | 'user' | 'group' | 'comment';

/** Preset for "Có lịch hẹn" (Has appointments) in the ⋮ menu. */
export type AppointmentPreset = 'upcoming' | 'today' | 'next7d' | 'any' | 'custom';

/**
 * "Có lịch hẹn" (Has appointments): conversations linked to an ERP calendar event (erp_calendar_events).
 * The preset is kept in state; the timestamp bounds are computed when querying via appointmentsFilterQuery.
 * For preset 'custom', `range` holds the chosen local-day window (built with customDateRange()).
 */
export interface ConversationAppointmentsFilter {
  preset: AppointmentPreset;
  range?: { fromTs: number; toTs: number; label: string } | null;
}

/**
 * "Có ghi chú" (Has notes): conversations with a note saved in Deplao; `range` = only notes written in it (null = any time).
 * The DB filters (DatabaseService.getContactsFiltered notesOnly / notesFromTs / notesToTs, crm_notes.created_at).
 */
export interface ConversationNotesFilter {
  range: { fromTs: number; toTs: number; label: string; preset?: string } | null;
}

export interface ConversationListFilterState {
  filter: ConversationListTab;
  contactType?: ConversationContactTypeFilter;
  mentionsOnly?: boolean;
  /** "Từ quảng cáo": only the customers of a Page who came from an ad (contacts.ad_ids). */
  adsOnly?: boolean;
  dateRange: { fromTs: number; toTs: number } | null;
  notes?: ConversationNotesFilter | null;
  appointments?: ConversationAppointmentsFilter | null;
  /** 'all' = every channel. */
  channel: string;
  /** Viewing a hidden conversation (the correct PIN was typed). */
  hiddenView: boolean;
}

export type ConversationMenuFilter =
  | 'others' | 'contactType' | 'unreplied' | 'mentions' | 'ads' | 'dateRange' | 'notes' | 'appointments' | 'channel';

/** The list is filtered → the "Tất cả" (All) tab is not lit. */
export function isConversationListFiltered(state: ConversationListFilterState): boolean {
  return state.filter !== 'all'
    || (state.contactType || 'all') !== 'all'
    || !!state.mentionsOnly
    || !!state.adsOnly
    || !!state.dateRange
    || !!state.notes
    || !!state.appointments
    || (state.channel || 'all') !== 'all'
    || state.hiddenView;
}

/** The ⋮ menu filters that are on, in menu order: each one a label with ✕. */
export function activeMenuFilters(state: ConversationListFilterState): ConversationMenuFilter[] {
  const active: ConversationMenuFilter[] = [];
  if (state.filter === 'others') active.push('others');
  if ((state.contactType || 'all') !== 'all') active.push('contactType');
  if (state.filter === 'unreplied') active.push('unreplied');
  if (state.mentionsOnly) active.push('mentions');
  if (state.adsOnly) active.push('ads');
  if (state.dateRange) active.push('dateRange');
  if (state.notes) active.push('notes');
  if (state.appointments) active.push('appointments');
  if ((state.channel || 'all') !== 'all') active.push('channel');
  return active;
}

/**
 * The database answers the "Chưa đọc" (Unread) tab, every ⋮ menu filter and the search text (labels are filtered in memory): the
 * list then draws its rows instead of the loaded pages. One condition for the read and for the lists: a filter that one of them
 * forgets shows its chip above a list that is not filtered.
 */
export function needsDatabaseList(state: ConversationListFilterState, search: string): boolean {
  return !!search || state.filter === 'unread' || activeMenuFilters(state).length > 0;
}

/**
 * The filters a row can answer by itself (unread, type, mention, ad, date, channel), same rules as DatabaseService.getContactsFiltered.
 * Applied again on the live rows: a conversation that was just read leaves the list at once, and the loaded pages stand in while
 * the database reads.
 */
export function matchesRowFilters(
  row: {
    contact_type?: string | null; unread_count?: number | null; has_mention?: number | null; last_message_time?: number | null;
    channel?: string | null; ad_ids?: string | null;
  },
  state: Pick<ConversationListFilterState, 'filter' | 'contactType' | 'mentionsOnly' | 'adsOnly' | 'dateRange'> & { channel?: string },
): boolean {
  const unread = Number(row.unread_count) > 0;
  if (state.filter === 'unread' && !unread) return false;
  if ((state.channel || 'all') !== 'all' && (row.channel || 'zalo') !== state.channel) return false;
  if (state.contactType === 'group' && row.contact_type !== 'group') return false;
  if (state.contactType === 'user' && (row.contact_type === 'group' || isCommentChat(row))) return false;
  if (state.contactType === 'comment' && !isCommentChat(row)) return false;
  if (state.mentionsOnly && !(unread && Number(row.has_mention) === 1)) return false;
  if (state.adsOnly && !isAdChat(row)) return false;
  return inConversationDateRange(row.last_message_time, state.dateRange);
}

/** Notes, appointments and a typed text are not on the rows: only the database knows which conversations match. */
export function rowsAnswerFilters(state: Pick<ConversationListFilterState, 'notes' | 'appointments'>, search: string): boolean {
  return !search && !state.notes && !state.appointments;
}

/**
 * The database's answer is a snapshot of the moment it was read. Conversations that are loaded are taken as they are now, and with
 * `addLoaded` the loaded ones it does not have come after them: a customer who writes while "Chưa đọc" (Unread) is open belongs in
 * that list. The caller filters the rows (matchesRowFilters) and sorts them.
 */
export function withLiveRows<T extends { contact_id: string }>(answer: readonly T[], loaded: readonly T[], addLoaded: boolean): T[] {
  const live = new Map<string, T>();
  for (const row of loaded) if (!live.has(row.contact_id)) live.set(row.contact_id, row);
  const rows = answer.map((row) => {
    const now = live.get(row.contact_id);
    return now ? { ...row, ...now } : row;
  });
  if (!addLoaded) return rows;
  for (const row of answer) live.delete(row.contact_id);
  for (const row of live.values()) rows.push(row);
  return rows;
}

/** The "Nhãn" (Labels) tab: the labels chosen and the two kinds of labels a conversation can have. */
export interface LabelFilterState {
  source: 'local' | 'zalo';
  /** None chosen = every conversation that has a label. */
  labelIds: readonly number[];
  /** 'all' = has every chosen label, 'any' = has one of them. */
  mode: 'all' | 'any';
  /** Labels made in Deplao: account → conversation → its label ids. */
  local: Readonly<Record<string, Readonly<Record<string, readonly number[]>> | undefined>>;
  /** Zalo's labels of each account, with their conversations. */
  zalo: Readonly<Record<string, ReadonlyArray<{ id: number; text: string; conversations?: string[] }> | undefined>>;
  /** Merged inbox: the Zalo labels offered, one per name. A chosen one stands for the labels with that name in every account. */
  mergedZalo?: ReadonlyArray<{ id: number; text: string }> | null;
}

/** Whether a conversation of this account passes the label filter. The labels are looked up once here, not again for every row. */
export function labelFilterOf(
  state: LabelFilterState,
  accountId: string,
): (row: { contact_id: string; contact_type?: string | null }) => boolean {
  const { labelIds, mode } = state;
  if (state.source === 'local') {
    const byConversation = state.local[accountId] || {};
    return (row) => {
      const own = byConversation[row.contact_id] || [];
      if (labelIds.length === 0) return own.length > 0;
      return mode === 'all' ? labelIds.every((id) => own.includes(id)) : labelIds.some((id) => own.includes(id));
    };
  }
  const labels = state.zalo[accountId] || [];
  const conversationsOf = (chosen: typeof labels) => new Set(chosen.flatMap((label) => label.conversations || []));
  const wanted = labelIds.length === 0 ? [conversationsOf(labels)] : labelIds.map((id) => {
    const name = state.mergedZalo?.find((label) => label.id === id)?.text;
    return conversationsOf(labels.filter((label) => (name === undefined ? label.id === id : label.text === name)));
  });
  return (row) => {
    // Zalo writes a group as g<id> in its labels
    const zaloId = row.contact_type === 'group' ? `g${row.contact_id}` : row.contact_id;
    const labelled = (conversations: ReadonlySet<string>) => conversations.has(zaloId) || conversations.has(row.contact_id);
    return mode === 'all' ? wanted.every(labelled) : wanted.some(labelled);
  };
}

/**
 * Filters that are on together although they cannot match the same conversation: "Chưa trả lời" (Not replied) looks at 1:1 chats
 * and comments, "Nhắc đến tôi" (Mentions me) only happens in groups, "Từ quảng cáo" (From an ad) marks 1:1 chats and comments under
 * ad posts. The empty list tells which ones, or it looks like a broken filter.
 */
export function clashingFilters(state: ConversationListFilterState): { unreplied: boolean; mentions: boolean; ads: boolean } {
  const unreplied = state.filter === 'unreplied';
  const mentions = !!state.mentionsOnly;
  const ads = !!state.adsOnly;
  return {
    unreplied: unreplied && (mentions || state.contactType === 'group'),
    mentions: mentions && (unreplied || ads || state.contactType === 'user' || state.contactType === 'comment'),
    ads: ads && (mentions || state.contactType === 'group'),
  };
}

/** The DB / REST options of the notes filter (none when it is off). */
export function notesFilterQuery(notes: ConversationNotesFilter | null | undefined): {
  notesOnly?: true;
  notesFromTs?: number;
  notesToTs?: number;
} {
  if (!notes) return {};
  return notes.range ? { notesOnly: true, notesFromTs: notes.range.fromTs, notesToTs: notes.range.toTs } : { notesOnly: true };
}

/** The notes filter's part of a list key (scroll position and query per list). */
export function notesFilterKey(notes: ConversationNotesFilter | null | undefined): string {
  if (!notes) return '';
  return notes.range ? `notes:${notes.range.fromTs}-${notes.range.toTs}` : 'notes:any';
}

/** The DB / REST options of the appointments filter (none when it is off); matches events overlapping the window. */
export function appointmentsFilterQuery(
  appointments: ConversationAppointmentsFilter | null | undefined,
  now = Date.now(),
): {
  appointmentsOnly?: true;
  appointmentsFromTs?: number;
  appointmentsToTs?: number;
} {
  if (!appointments) return {};
  if (appointments.preset === 'upcoming') {
    return { appointmentsOnly: true, appointmentsFromTs: now };
  }
  if (appointments.preset === 'today') {
    return { appointmentsOnly: true, appointmentsFromTs: localDayStart(now), appointmentsToTs: localDayEnd(now) };
  }
  if (appointments.preset === 'next7d') {
    const end = new Date(now);
    end.setDate(end.getDate() + 7);
    return { appointmentsOnly: true, appointmentsFromTs: now, appointmentsToTs: localDayEnd(end.getTime()) };
  }
  if (appointments.preset === 'custom' && appointments.range) {
    return {
      appointmentsOnly: true,
      appointmentsFromTs: appointments.range.fromTs,
      appointmentsToTs: appointments.range.toTs,
    };
  }
  return { appointmentsOnly: true };
}

/** The appointments filter's part of a list key. */
export function appointmentsFilterKey(appointments: ConversationAppointmentsFilter | null | undefined): string {
  if (!appointments) return '';
  if (appointments.preset === 'custom' && appointments.range) {
    return `appointments:custom:${appointments.range.fromTs}-${appointments.range.toTs}`;
  }
  return `appointments:${appointments.preset}`;
}

/** Clicking an on / off item of the ⋮ menu (Other, Not replied): clicking it again while on = back to the main list. */
export function toggleMenuFilter(current: ConversationListTab, item: 'others' | 'unreplied'): ConversationListTab {
  return current === item ? 'all' : item;
}

/**
 * Number of conversations in "Khác (lưu trữ)" (Other, archived) by the DB flag (including pages not loaded yet), minus the locked hidden conversations: matches the number
 * shown on the label when the folder is opened. Previously it only counted the conversations already loaded (menu 172, label 183).
 */
export function othersFolderCount(
  accountIds: readonly string[],
  others: Readonly<Record<string, ReadonlySet<string> | undefined>>,
  isHiddenLocked: (accountId: string, contactId: string) => boolean,
): number {
  let total = 0;
  for (const accountId of new Set(accountIds)) {
    if (!accountId) continue;
    for (const contactId of others[accountId] || []) {
      if (!isHiddenLocked(accountId, contactId)) total += 1;
    }
  }
  return total;
}
