/**
 * RestApiHandlers: REST API handlers for HttpRelayService.
 *
 * These functions are called by HttpRelayService when an employee makes a request:
 *   /api/query/*    → READ (GET)
 *   /api/command/*  → WRITE (POST, PUT, PATCH, DELETE)
 *   /api/boot       → INITIAL DATA
 *   /api/media/*    → FILE SERVING (in mediaHandler.ts)
 *   /api/search/*   → SEARCH
 *
 * Every handler receives (employee, params) and returns a JSON-serializable object.
 */

import DatabaseService from '../../database/DatabaseService';
import { clampMediaPageLimit, normalizeMediaCursor } from '../../database/mediaMessagesQuery';
import { getCRMChannelDecision } from '../../crm/CRMChannelCapabilityService';
import {
  labelsVisibleToAccounts, maskProxyRow, ownedByAccounts, toConversationItem, toMessageItem,
  workflowRowToDto, workflowVisibleToAccounts,
} from '../employeeRestRead';
import { tr } from '../../../shared/i18n';

// ── Types ───────────────────────────────────────────────────────────

interface RegisteredEmployee {
  employee_id: string;
  display_name: string;
  avatar_url: string;
  username: string;
  token: string;
  assigned_accounts: string[];
}

interface JsonResponse {
  success: boolean;
  data?: any;
  error?: string;
  pagination?: { page: number; limit: number; total: number; hasMore: boolean };
}

// ── Helper ──────────────────────────────────────────────────────────

function db(): DatabaseService {
  return DatabaseService.getInstance();
}

function success(data: any, pagination?: JsonResponse['pagination']): JsonResponse {
  const res: JsonResponse = { success: true };
  if (data !== undefined) res.data = data;
  if (pagination) res.pagination = pagination;
  return res;
}

function error(msg: string, code?: string): JsonResponse {
  return { success: false, error: msg };
}

/**
 * zaloIds of a multi-account analytics report (JSON array or "a,b"). Every one of them must be
 * assigned to the employee — as for proxy actions — or the whole request is refused.
 */
function assignedAnalyticsAccounts(employee: RegisteredEmployee, raw: any): { ids: string[] } | { error: string } {
  const list: any[] = Array.isArray(raw) ? raw : String(raw ?? '').split(',');
  const ids = Array.from(new Set(list.map(id => String(id ?? '').trim()).filter(Boolean)));
  if (ids.length === 0) return { error: 'Missing zaloIds' };
  const assigned = new Set(employee.assigned_accounts || []);
  if (ids.some(id => !assigned.has(id))) return { error: tr('Không có quyền truy cập tài khoản này') };
  return { ids };
}

/** The employee's assigned accounts (strings). */
function assignedIds(employee: RegisteredEmployee): string[] {
  return (employee.assigned_accounts || []).map(String);
}

/** limit within [1, max], default `fallback` (REST parameters are always strings). */
function clampLimit(raw: unknown, fallback: number, max: number): number {
  const n = Math.floor(Number(raw));
  return Math.min(Math.max(Number.isFinite(n) && n > 0 ? n : fallback, 1), max);
}

/**
 * Boot data for ONE account (/api/boot → byAccount): first page of conversations, labels + label assignments, quick messages,
 * pins, flags (mute / Other / archive), notification settings. Each part fails on its own → empty, without breaking the whole boot.
 */
async function bootAccountData(zaloId: string): Promise<Record<string, any>> {
  const safe = <T,>(fn: () => T, fallback: T): T => { try { return fn() ?? fallback; } catch { return fallback; } };
  const read = (sql: string): Promise<any[]> => db().queryAsync<any>(sql, [zaloId], 'heavy').catch(() => []);
  const conversations = (await read(`SELECT * FROM contacts WHERE owner_zalo_id = ? ORDER BY last_message_time DESC LIMIT 50`)).map(toConversationItem);
  const totalConversations = Number((await read(`SELECT COUNT(*) as cnt FROM contacts WHERE owner_zalo_id = ?`))[0]?.cnt) || 0;
  const notifSettings = safe(() => {
    const raw = db().getSetting(`notifSettings_${zaloId}`);
    return raw ? JSON.parse(raw) : null;
  }, null as any);
  return {
    conversations,
    totalConversations,
    labels: safe(() => db().getLocalLabels(zaloId), [] as any[]),
    labelThreads: await db().getLocalLabelThreadsAsync(zaloId).catch(() => [] as any[]),
    quickMessages: safe(() => db().getLocalQuickMessages(zaloId), [] as any[]),
    pinnedConversations: safe(() => db().getLocalPinnedConversations(zaloId), [] as string[]),
    flags: await db().getContactsWithFlagsAsync(zaloId).catch(() => [] as any[]),
    notifSettings,
  };
}

// ── Handlers ────────────────────────────────────────────────────────

export const handlers = {
  // ═══════════════════════════════════════════════════════════════
  // BOOT API: all the data a newly connected employee needs
  // ═══════════════════════════════════════════════════════════════

  async getBoot(employee: RegisteredEmployee, _params: any): Promise<JsonResponse> {
    const zaloIds = assignedIds(employee);
    if (zaloIds.length === 0) return success({
      conversations: [], totalConversations: 0, accounts: [],
      labels: [], quickMessages: [], pinnedConversations: [],
      settings: {}, drafts: [], byAccount: {},
    });

    // Boot data for EVERY assigned account (previously only the first account: employees with several accounts
    // were missing the second account's data). The top-level fields (conversations, labels...) still equal the first account for old builds.
    const byAccount: Record<string, Record<string, any>> = {};
    for (const zaloId of zaloIds) byAccount[zaloId] = await bootAccountData(zaloId);

    const mainZaloId = zaloIds[0];
    const main = byAccount[mainZaloId];
    const conversations = main.conversations;
    const totalConversations = main.totalConversations;
    const labels: any[] = main.labels;
    const quickMessages: any[] = main.quickMessages;
    const pinnedConversations: string[] = main.pinnedConversations;

    // Drafts
    let drafts: any[] = [];
    try {
      drafts = (db().getDrafts(mainZaloId) || []).map((d: any) => ({
        thread_id: d.threadId,
        content: d.content,
        updated_at: d.updatedAt,
      }));
    } catch {}

    // Accounts info (safe columns only)
    const accountsData = zaloIds.map(zaloId => {
      let acc: any;
      try {
        const rows = db().query<any>('SELECT zalo_id, full_name, avatar_url, phone, is_active, listener_active FROM accounts WHERE zalo_id=?', [zaloId]);
        acc = rows[0] || { zalo_id: zaloId, full_name: '', avatar_url: '', phone: '', is_active: 1, listener_active: 0 };
      } catch { acc = { zalo_id: zaloId, full_name: '', avatar_url: '', phone: '', is_active: 1, listener_active: 0 }; }
      // Zalo My Documents (the built-in Zalo conversation)
      let send2meId = '';
      try { send2meId = db().getMyDocumentsId(zaloId) || ''; } catch {}
      return { ...acc, send2me_id: send2meId };
    });

    return success({
      conversations,
      totalConversations,
      accounts: accountsData,
      labels,
      quickMessages,
      pinnedConversations,
      drafts,
      byAccount,
      serverTime: Date.now(),
    });
  },

  // ═══════════════════════════════════════════════════════════════
  // CONVERSATIONS
  // ═══════════════════════════════════════════════════════════════

  async getConversations(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');

    // Cap of 500 like the IPC path (DataAccessor.getConversations): CRM / groups ask for 500-999; previously employees only got 200
    const limit = clampLimit(params.limit, 50, 500);
    const offset = Math.max(parseInt(params.offset) || 0, 0);
    const search = params.search !== undefined && params.search !== null ? String(params.search) : '';

    // Build the query with SQL LIMIT/OFFSET, do not load everything
    let whereClause = 'owner_zalo_id = ?';
    const queryParams: any[] = [zaloId];
    const countParams: any[] = [zaloId];

    // Word by word, accent-insensitive, like the search box (DatabaseService.contactSearchSql)
    const searchSql = search ? db().contactSearchSql(search) : null;
    if (searchSql) {
      whereClause += ` AND ${searchSql.sql}`;
      queryParams.push(...searchSql.params);
      countParams.push(...searchSql.params);
    }
    // ids=a,b,c: only these conversations (pinned conversations are on a later page: ConversationList loads them separately), at most 200
    if (params.ids !== undefined && params.ids !== null && params.ids !== '') {
      const ids = [...new Set((Array.isArray(params.ids) ? params.ids : String(params.ids).split(','))
        .map((id: any) => String(id).trim()).filter(Boolean))].slice(0, 200);
      if (ids.length === 0) return success({ items: [], total: 0 }, { page: 1, limit, total: 0, hasMore: false });
      const marks = ids.map(() => '?').join(', ');
      whereClause += ` AND contact_id IN (${marks})`;
      queryParams.push(...ids);
      countParams.push(...ids);
    }

    const total = (await db().queryAsync<any>(
      `SELECT COUNT(*) as cnt FROM contacts WHERE ${whereClause}`, countParams, 'heavy'
    ))[0]?.cnt || 0;

    // is_replied (replied / not replied, based on the latest real message) like the IPC getContactsFiltered path
    const page = await db().queryAsync<any>(
      `SELECT contacts.*, ${db().replyStateColumnSql()} AS is_replied, ${db().lastOutgoingColumnSql()} AS last_outgoing FROM contacts WHERE ${whereClause} ORDER BY last_message_time DESC LIMIT ? OFFSET ?`,
      [...queryParams, limit, offset], 'heavy'
    ) || [];

    // Full row like IPC (channel, is_in_others, is_forum, telegram_*...), see toConversationItem
    const items = page.map(toConversationItem);

    return success({ items, total }, {
      page: Math.floor(offset / limit) + 1,
      limit,
      total,
      hasMore: offset + limit < total,
    });
  },

  /**
   * Like IPC db:getContactsFiltered: the conversation list filters (channel, search, Unread, Other, Not replied, date
   * range, Has notes) run DatabaseService.getContactsFiltered on the Boss DB for the assigned account (checkEmployeeAccess has already checked
   * `zaloId`). No limit → every matching conversation, like the IPC path.
   */
  async getConversationsFiltered(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');
    const flag = (value: unknown) => value === true || value === 'true' || value === '1' || value === 1;
    const positive = (value: unknown) => {
      const n = Number(value);
      return Number.isFinite(n) && n > 0 ? n : undefined;
    };
    const contactType = ['user', 'group', 'comment'].includes(params.contactType) ? params.contactType : undefined;
    let appointmentsOnly = flag(params.appointmentsOnly);
    let appointmentsFromTs = positive(params.appointmentsFromTs);
    let appointmentsToTs = positive(params.appointmentsToTs);
    if (appointmentsOnly || appointmentsFromTs !== undefined || appointmentsToTs !== undefined) {
      let canViewCalendar = false;
      try {
        const { default: ErpAuthContext } = require('../../erp/ErpAuthContext');
        const ctx = ErpAuthContext.forEmployee(String(employee.employee_id));
        ErpAuthContext.requirePermission('calendar.view', ctx);
        canViewCalendar = true;
      } catch {
        canViewCalendar = false;
      }
      if (!canViewCalendar) {
        appointmentsOnly = false;
        appointmentsFromTs = undefined;
        appointmentsToTs = undefined;
      }
    }
    const rows = await db().getContactsFilteredAsync(String(zaloId), {
      channel: params.channel ? String(params.channel) : undefined,
      search: params.search ? String(params.search) : undefined,
      unreadOnly: flag(params.unreadOnly),
      othersOnly: flag(params.othersOnly),
      excludeOthers: flag(params.excludeOthers),
      contactType,
      unrepliedOnly: flag(params.unrepliedOnly),
      mentionsOnly: flag(params.mentionsOnly),
      adsOnly: flag(params.adsOnly),
      fromTs: positive(params.fromTs),
      toTs: positive(params.toTs),
      notesOnly: flag(params.notesOnly),
      notesFromTs: positive(params.notesFromTs),
      notesToTs: positive(params.notesToTs),
      appointmentsOnly,
      appointmentsFromTs,
      appointmentsToTs,
      limit: positive(params.limit),
      offset: positive(params.offset),
    }) || [];
    return success({ items: rows.map(toConversationItem) });
  },

  async getConversationsUpdates(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');

    const sinceTs = parseInt(params.sinceTs) || 0;
    const limit = Math.min(parseInt(params.limit) || 200, 500);

    const items = (await db().queryAsync<any>(
      `SELECT * FROM contacts WHERE owner_zalo_id = ? AND last_message_time > ? ORDER BY last_message_time DESC LIMIT ?`,
      [zaloId, sinceTs, limit]
    ) || []).map((c: any) => ({
      contact_id: c.contact_id,
      owner_zalo_id: c.owner_zalo_id || '',
      display_name: c.display_name || '',
      avatar_url: c.avatar_url || '',
      last_message: c.last_message || '',
      last_message_time: c.last_message_time || 0,
      unread_count: c.unread_count || 0,
      is_group: c.is_group ? 1 : 0,
      is_muted: c.is_muted ? 1 : 0,
    }));

    return success({ items, total: items.length });
  },

  getConversationById(employee: RegisteredEmployee, params: any): JsonResponse {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId || !params.contactId) return error('Missing zaloId or contactId');

    const contact = (db().query<any>(
      `SELECT * FROM contacts WHERE owner_zalo_id = ? AND contact_id = ? LIMIT 1`,
      [zaloId, params.contactId]
    ))[0] || null;
    return success(contact);
  },

  // ═══════════════════════════════════════════════════════════════
  // MESSAGES
  // ═══════════════════════════════════════════════════════════════

  async getMessages(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId || !params.threadId) return error('Missing zaloId or threadId');

    // Cap of 200 like IPC db:getMessages (ChatHeader asks for 200; previously employees only got 100)
    const limit = clampLimit(params.limit, 50, 200);
    const offset = Math.max(parseInt(params.offset) || 0, 0);
    const before = params.before ? parseInt(params.before) : undefined;

    // If before is given → cursor-based, otherwise → offset-based
    const topicId = params.topicId ? String(params.topicId) : undefined;
    const messages = await db().getMessagesAsync(zaloId, params.threadId, limit, before ? 0 : offset, before, topicId);
    const hasMore = messages.length >= limit;

    console.log(`[RestApi] getMessages: zaloId=${zaloId} threadId=${params.threadId} limit=${limit} → ${messages.length} msgs`);

    // Full row like IPC (channel, reply_to_id, status, is_edited...); previously missing → quotes / albums / edited-message display broke
    // display differs by owner (see toMessageItem)
    const items = messages.map(toMessageItem);

    return success({ items, total: items.length }, {
      page: 1,
      limit,
      total: items.length,
      hasMore,
    });
  },

  async getMessagesAround(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    const rawTs = params.timestamp ?? params.msgId; // DataAccessor sends both (msgId = timestamp, the old name)
    if (!zaloId || !params.threadId || !rawTs) return error('Missing params');

    // Messages around a timestamp: default 50, cap 200 like IPC (previously 20 / cap 50: "jump to message" lacked context)
    const timestamp = parseInt(rawTs) || Date.now();
    const limit = clampLimit(params.limit, 50, 200);

    const around = await db().getMessagesAroundAsync(zaloId, params.threadId, timestamp, limit);
    return success({ items: around || [] });
  },

  /** Opening at the first unread message (like IPC db:getUnreadWindow): the window around it + whether more remain each way. */
  async getUnreadWindow(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    const unread = parseInt(params.unread);
    if (!zaloId || !params.threadId || !(unread > 0)) return error('Missing params');
    const window = await db().getUnreadWindowAsync(zaloId, params.threadId, unread, clampLimit(params.before, 10, 100), clampLimit(params.after, 30, 100));
    return success({
      items: window.messages.map(toMessageItem),
      anchorMsgId: window.anchorMsgId,
      hasOlder: window.hasOlder,
      hasNewer: window.hasNewer,
      // Telegram: unread messages missing from the DB after the read mark (the employee's chat window asks Telegram while scrolling)
      missing: window.missing || 0,
    });
  },

  /** Messages after a timestamp, oldest first (like IPC db:getMessagesAfter). */
  async getMessagesAfter(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    const after = parseInt(params.after);
    if (!zaloId || !params.threadId || !(after >= 0)) return error('Missing params');
    const messages = await db().getMessagesAfterAsync(zaloId, params.threadId, after, clampLimit(params.limit, 40, 200));
    return success({ items: messages.map(toMessageItem) });
  },

  async getFileMessages(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId || !params.threadId) return error('Missing zaloId or threadId');

    const limit = Math.min(parseInt(params.limit) || 50, 100);
    const offset = parseInt(params.offset) || 0;

    const messages = await db().getFileMessagesAsync(zaloId, params.threadId, limit, offset);
    return success({ items: messages || [] }, {
      page: Math.floor(offset / limit) + 1,
      limit,
      total: messages?.length || 0,
      hasMore: (messages?.length || 0) >= limit,
    });
  },

  async getMediaMessages(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');

    const limit = Math.min(parseInt(params.limit) || 50, 200);
    const offset = parseInt(params.offset) || 0;
    // beforeTs/afterTs (+ beforeMsgId/afterMsgId): keyset page for the image viewer gallery (newest-first).
    // `cursor: true` in the reply tells the employee app the cursor was applied (older Boss builds ignore it).
    const cursor = params.threadId ? normalizeMediaCursor(params) : null;

    const messages = !params.threadId
        ? await db().getAllLocalMediaMessagesAsync(zaloId)
        : cursor
            ? await db().getMediaMessagesAsync(zaloId, params.threadId, clampMediaPageLimit(params.limit), 0, cursor)
            : await db().getMediaMessagesAsync(zaloId, params.threadId, limit, offset);

    return success(cursor ? { items: messages || [], cursor: true } : { items: messages || [] }, {
      page: Math.floor(offset / limit) + 1,
      limit,
      total: messages?.length || 0,
      hasMore: (messages?.length || 0) >= limit,
    });
  },

  getMessageById(employee: RegisteredEmployee, params: any): JsonResponse {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId || !params.msgId) return error('Missing zaloId or msgId');

    const msg = db().getMessageById(zaloId, params.msgId, params.threadId);
    return success(msg || null);
  },

  // ═══════════════════════════════════════════════════════════════
  // SEARCH
  // ═══════════════════════════════════════════════════════════════

  async searchMessages(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    // DataAccessor sends `query` (same parameter name as IPC db:searchMessages); old builds send `q`. Previously only `q` was read →
    // employee message search always failed with "Missing zaloId or query".
    const raw = params.query ?? params.q;
    if (!zaloId || raw === undefined || raw === null) return error('Missing zaloId or query');

    const query = String(raw).trim();
    if (!query) return success({ items: [], total: 0 });

    // Like IPC: pages of at most 100 rows. zaloIds (merged inbox) must all be assigned to the employee, like analytics reports.
    const limit = clampLimit(params.limit, 100, 100);
    let ownerIds = [String(zaloId)];
    if (params.zaloIds !== undefined && params.zaloIds !== null && params.zaloIds !== '') {
      const picked = assignedAnalyticsAccounts(employee, params.zaloIds);
      if ('error' in picked) return error(picked.error);
      ownerIds = picked.ids;
    }
    const page = await db().searchMessagesPageAsync({
      ownerIds,
      query,
      threadId: params.threadId ? String(params.threadId) : undefined,
      limit,
      offset: Math.max(0, Math.floor(Number(params.offset) || 0)),
    });

    // Full message row like IPC (`content` for filtering / display, `timestamp` for jumping to the message, `search_text` = what
    // matched) + the old thread_name/snippet
    const items = (page.rows || []).map((m: any) => ({
      ...m,
      thread_name: m.thread_name || m.thread_id || '',
      snippet: extractSnippet(m.search_text || m.content, query),
    }));

    return success({ items, total: items.length, has_more: page.hasMore, indexing_percent: page.indexingPercent });
  },

  /**
   * Contact picker (workflow, AI workflow): accent-insensitive search + type filter + paging, like IPC db:searchContactsForPicker
   * (previously employees got an empty stub). zaloId is required (the first account is never guessed).
   */
  async searchContactsForPicker(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId ? String(params.zaloId) : '';
    if (!zaloId) return error('Missing zaloId');
    const ids = Array.isArray(params.ids)
      ? params.ids.map(String)
      : (params.ids ? String(params.ids).split(',').map((s: string) => s.trim()).filter(Boolean) : undefined);
    const result = await db().searchContactsForPickerAsync(zaloId, {
      search: params.search !== undefined && params.search !== null ? String(params.search) : undefined,
      type: params.type === 'user' || params.type === 'group' ? params.type : 'all',
      limit: params.limit !== undefined ? Number(params.limit) : undefined,
      offset: params.offset !== undefined ? Number(params.offset) : undefined,
      ids,
    });
    return success(result || { items: [], total: 0, counts: { all: 0, user: 0, group: 0 } });
  },

  /** Contact by phone number (business card suggestion when typing a number), like IPC db:searchContactByPhone; null = none. */
  searchContactByPhone(employee: RegisteredEmployee, params: any): JsonResponse {
    const zaloId = params.zaloId ? String(params.zaloId) : '';
    const phone = String(params.phone ?? '').trim();
    if (!zaloId || !phone) return error('Missing zaloId or phone');
    return success(db().searchContactByPhone(zaloId, phone) || null);
  },

  // ═══════════════════════════════════════════════════════════════
  // FRIENDS
  // ═══════════════════════════════════════════════════════════════

  async getFriends(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');

    const friends = await db().getFriendsAsync(zaloId) || [];
    const lastFetched = await db().getFriendsLastFetchedAsync(zaloId) || 0;
    return success({ items: friends, lastFetched });
  },

  getFriendCheck(employee: RegisteredEmployee, params: any): JsonResponse {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId || !params.userId) return error('Missing zaloId or userId');
    try {
      // Same rule as IPC db:isFriend: the friends table, then the contacts.is_friend flag (the friend list is not synced yet)
      return success({ isFriend: !!db().checkIsFriend(String(zaloId), String(params.userId)) });
    } catch {
      return success({ isFriend: false });
    }
  },

  // ═══════════════════════════════════════════════════════════════
  // FRIEND REQUESTS
  // ═══════════════════════════════════════════════════════════════

  getFriendRequests(employee: RegisteredEmployee, params: any): JsonResponse {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');

    const direction = params.direction === 'sent' ? 'sent' : 'received';
    const all = db().getFriendRequests(zaloId, direction) || [];
    const total = all.length;
    // Like IPC: returns the FULL list (previously cut at 50 → employees saw at most 50 friend requests and the count was wrong); only paginate when
    // the caller passes a limit
    const paged = params.limit !== undefined && params.limit !== '';
    const offset = Math.max(parseInt(params.offset) || 0, 0);
    const items = paged ? all.slice(offset, offset + clampLimit(params.limit, 50, 500)) : all;
    const lastFetched = db().getFriendRequestsLastFetched(zaloId, direction) || 0;
    return success({ items, total, lastFetched });
  },

  // ═══════════════════════════════════════════════════════════════
  // GROUPS
  // ═══════════════════════════════════════════════════════════════

  async getGroupMembers(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId || !params.groupId) return error('Missing zaloId or groupId');

    const members = await db().getGroupMembersAsync(zaloId, params.groupId) || [];
    return success({ items: members });
  },

  /** Like IPC db:getGroupMembersPage: one page of members + total, searched by `query`. */
  async getGroupMembersPage(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId || !params.groupId) return error('Missing zaloId or groupId');

    const page = await db().getGroupMembersPageAsync(zaloId, params.groupId, {
      query: params.query || '',
      limit: params.limit !== undefined && params.limit !== '' ? Number(params.limit) : undefined,
      offset: params.offset !== undefined && params.offset !== '' ? Number(params.offset) : undefined,
      ownerRole: params.ownerRole !== undefined && params.ownerRole !== '' ? Number(params.ownerRole) : undefined,
      namedOnly: params.namedOnly === true || params.namedOnly === 'true' || params.namedOnly === '1',
    });
    return success({ items: page.members, total: page.total, leftTotal: page.leftTotal });
  },

  async getAllGroupMembers(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');

    const rows = await db().getAllGroupMembersAsync(zaloId) || [];
    return success({ items: rows });
  },

  // ═══════════════════════════════════════════════════════════════
  // CRM NOTES
  // ═══════════════════════════════════════════════════════════════

  async getCRMNotes(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId || !params.contactId) return error('Missing zaloId or contactId');

    const notes = await db().getCRMNotesAsync(zaloId, params.contactId) || [];
    return success({ items: notes });
  },

  // ═══════════════════════════════════════════════════════════════
  // CRM CAMPAIGNS
  // ═══════════════════════════════════════════════════════════════

  async getCRMCampaigns(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');

    // Like IPC crm:getCampaigns: a channel without campaign support → empty list
    if (!getCRMChannelDecision(String(zaloId), 'campaign').allowed) return success({ items: [] });
    const campaigns = await db().getCRMCampaignsAsync(zaloId) || [];
    return success({ items: campaigns });
  },

  // ═══════════════════════════════════════════════════════════════
  // LABELS
  // ═══════════════════════════════════════════════════════════════

  getLabels(employee: RegisteredEmployee, params: any): JsonResponse {
    const zaloId = params.zaloId ? String(params.zaloId) : '';
    if (zaloId) return success({ items: db().getLocalLabels(zaloId) || [] });
    // No account passed (Settings → Labels, workflow): shared labels + labels of EVERY assigned account, the IPC path returns
    // every label on the machine; previously Boss returned the labels of the FIRST assigned account (the second account's labels were missing)
    return success({ items: labelsVisibleToAccounts(db().getLocalLabels() || [], assignedIds(employee)) });
  },

  async getLabelThreads(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');

    const threads = await db().getLocalLabelThreadsAsync(zaloId) || [];
    return success({ items: threads });
  },

  // ═══════════════════════════════════════════════════════════════
  // QUICK MESSAGES
  // ═══════════════════════════════════════════════════════════════

  getQuickMessages(employee: RegisteredEmployee, params: any): JsonResponse {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');

    const items = db().getLocalQuickMessages(zaloId) || [];
    return success({ items });
  },

  // ═══════════════════════════════════════════════════════════════
  // DRAFTS
  // ═══════════════════════════════════════════════════════════════

  getDrafts(employee: RegisteredEmployee, params: any): JsonResponse {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');

    const draftsData = (db().getDrafts(zaloId) || []).map((d: any) => ({
      threadId: d.threadId,
      content: d.content,
      updatedAt: d.updatedAt,
    }));
    return success({ items: draftsData });
  },

  // ═══════════════════════════════════════════════════════════════
  // LINKS
  // ═══════════════════════════════════════════════════════════════

  async getLinks(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId || !params.threadId) return error('Missing zaloId or threadId');

    const limit = Math.min(parseInt(params.limit) || 50, 100);
    const offset = parseInt(params.offset) || 0;

    const links = await db().getLinksAsync(zaloId, params.threadId, limit, offset) || [];
    return success({ items: links });
  },

  // ═══════════════════════════════════════════════════════════════
  // SETTINGS
  // ═══════════════════════════════════════════════════════════════

  getSetting(employee: RegisteredEmployee, params: any): JsonResponse {
    if (!params.key) return error('Missing key');
    const value = db().getSetting(params.key);
    return success({ key: params.key, value });
  },

  // ═══════════════════════════════════════════════════════════════
  // PINNED CONVERSATIONS
  // ═══════════════════════════════════════════════════════════════

  getPinnedConversations(employee: RegisteredEmployee, params: any): JsonResponse {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');

    const threadIds = db().getLocalPinnedConversations(zaloId) || [];
    return success({ items: threadIds });
  },

  // ═══════════════════════════════════════════════════════════════
  // AUTO MARK AS READ
  // ═══════════════════════════════════════════════════════════════

  async getUnreadConversations(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = String(params.zaloId || employee.assigned_accounts[0] || '');
    if (!zaloId || !(employee.assigned_accounts || []).map(String).includes(zaloId)) return error(tr('Không có quyền truy cập tài khoản này'));
    const number = (value: unknown) => (value === undefined || value === null || value === '' ? undefined : Number(value));
    const items = await db().getUnreadConversationsAsync(zaloId, {
      from: number(params.from),
      to: number(params.to),
      includeOthers: params.includeOthers === true || params.includeOthers === 'true',
      channel: params.channel ? String(params.channel) : undefined,
    });
    return success({ items });
  },

  // ═══════════════════════════════════════════════════════════════
  // STARRED MESSAGES ("Tin đánh dấu")
  // ═══════════════════════════════════════════════════════════════

  async getStarredMessages(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const assigned = new Set((employee.assigned_accounts || []).map(String));
    const requested: string[] = Array.isArray(params.zaloIds) && params.zaloIds.length
      ? params.zaloIds.map(String)
      : [String(params.zaloId || employee.assigned_accounts[0] || '')];
    const zaloIds = requested.filter(id => id && assigned.has(id));
    if (!zaloIds.length) return error(tr('Không có quyền truy cập tài khoản này'));
    if (params.mode === 'keys') return success({ items: db().getStarredMessageKeys(zaloIds[0]) });
    const limit = Math.max(1, Math.min(200, Number(params.limit) || 50));
    const rows = await db().getStarredMessagesAsync(zaloIds, limit + 1, Math.max(0, Number(params.offset) || 0));
    return success({ items: rows.slice(0, limit), hasMore: rows.length > limit });
  },

  // ═══════════════════════════════════════════════════════════════
  // PINNED MESSAGES
  // ═══════════════════════════════════════════════════════════════

  getPinnedMessages(employee: RegisteredEmployee, params: any): JsonResponse {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId || !params.threadId) return error('Missing zaloId or threadId');
    const pins = db().getPinnedMessages(zaloId, params.threadId) || [];
    return success({ items: pins });
  },

  // ═══════════════════════════════════════════════════════════════
  // STICKERS
  // ═══════════════════════════════════════════════════════════════

  getStickerPacksHandler(employee: RegisteredEmployee, _params: any): JsonResponse {
    const packs = db().getStickerPacks() || [];
    return success({ items: packs });
  },

  async getRecentStickersHandler(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const limit = Math.min(parseInt(params.limit) || 30, 100);
    const stickers = await db().getRecentStickersAsync(limit) || [];
    return success({ items: stickers });
  },

  getStickersByIdsHandler(employee: RegisteredEmployee, params: any): JsonResponse {
    const ids: number[] = params.stickerIds || params.ids || [];
    if (ids.length === 0) return success({ items: [] });
    const stickers = db().getStickersByIds(ids) || [];
    return success({ items: stickers });
  },

  // ═══════════════════════════════════════════════════════════════
  // CRM TAGS
  // ═══════════════════════════════════════════════════════════════

  getCRMTagsHandler(employee: RegisteredEmployee, params: any): JsonResponse {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');
    // CRM tags are stored in crm_tags table — query by owner_zalo_id
    const tags = db().query<any>(
      `SELECT * FROM crm_tags WHERE owner_zalo_id = ? ORDER BY name ASC`, [zaloId]
    ) || [];
    return success({ items: tags });
  },

  // ═══════════════════════════════════════════════════════════════
  // BANK CARDS
  // ═══════════════════════════════════════════════════════════════

  getBankCardsHandler(employee: RegisteredEmployee, params: any): JsonResponse {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');
    const cards = db().getBankCards(zaloId) || [];
    return success({ items: cards });
  },

  // ═══════════════════════════════════════════════════════════════
  // PROXIES
  // ═══════════════════════════════════════════════════════════════

  // The proxy password never leaves the Boss machine (previously the whole row was returned to every employee)
  getProxies(employee: RegisteredEmployee, _params: any): JsonResponse {
    const proxies = (db().getProxies() || []).map(maskProxyRow);
    return success({ items: proxies });
  },

  getProxyById(employee: RegisteredEmployee, params: any): JsonResponse {
    const id = parseInt(params.id) || 0;
    if (!id) return error('Missing proxy id');
    const proxy = db().getProxyById(id);
    return success(proxy ? maskProxyRow(proxy) : null);
  },

  // ═══════════════════════════════════════════════════════════════
  // FRIENDS — last fetched
  // ═══════════════════════════════════════════════════════════════

  async getFriendsLastFetchedHandler(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');
    const lastFetched = await db().getFriendsLastFetchedAsync(zaloId) || 0;
    return success({ lastFetched });
  },

  // ═══════════════════════════════════════════════════════════════
  // STICKERS — extended
  // ═══════════════════════════════════════════════════════════════

  getStickerByIdHandler(employee: RegisteredEmployee, params: any): JsonResponse {
    const id = parseInt(params.stickerId) || 0;
    if (!id) return error('Missing stickerId');
    const sticker = db().getStickerById(id);
    return success(sticker || null);
  },

  async getStickersByPackIdHandler(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const catId = parseInt(params.catId) || 0;
    if (!catId) return error('Missing catId');
    const stickers = await db().getStickersByPackIdAsync(catId) || [];
    return success({ items: stickers });
  },

  getKeywordStickersHandler(employee: RegisteredEmployee, params: any): JsonResponse {
    if (!params.keyword) return error('Missing keyword');
    const stickerIds = db().getKeywordStickers(String(params.keyword));
    // null = keyword NOT in the cache yet (the caller asks the API), [] = searched, no sticker found, like IPC. Previously null
    // became [] → the employee's sticker suggestions never called the API for a new keyword.
    return success({ stickerIds: Array.isArray(stickerIds) ? stickerIds : null });
  },

  async getCachedPackSummariesHandler(employee: RegisteredEmployee, _params: any): Promise<JsonResponse> {
    const packs = await db().getAllCachedPackSummariesAsync() || [];
    return success({ items: packs });
  },

  // ═══════════════════════════════════════════════════════════════
  // CRM — extended
  // ═══════════════════════════════════════════════════════════════

  async getCRMContactsHandler(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');
    const opts = params.opts || {};
    const result = await db().getCRMContactsAsync(zaloId, opts) || { contacts: [], total: 0 };
    return success({ items: result.contacts || result, total: result.total || 0 });
  },

  async getContactStatsHandler(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');
    const stats = await db().getContactStatsAsync(zaloId);
    return success(stats);
  },

  async getCampaignContactsHandler(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const id = parseInt(params.campaignId) || 0;
    if (!id) return error('Missing campaignId');
    // Only campaignId (no account parameter → checkEmployeeAccess cannot block it): the campaign must belong to
    // an assigned account. "Does not exist" and "not assigned" are not told apart.
    const campaign = db().getCRMCampaign(id);
    if (!campaign || !assignedIds(employee).includes(String(campaign.owner_zalo_id))) {
      return error(tr('Không tìm thấy chiến dịch'));
    }
    const contacts = await db().getCampaignContactsAsync(id) || [];
    return success({ items: contacts });
  },

  /** Campaign performance (delivered / seen / replied): like the contact list, the campaign must belong to an assigned account. */
  async getCampaignEngagementHandler(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const id = parseInt(params.campaignId) || 0;
    if (!id) return error('Missing campaignId');
    const campaign = db().getCRMCampaign(id);
    if (!campaign || !assignedIds(employee).includes(String(campaign.owner_zalo_id))) {
      return error(tr('Không tìm thấy chiến dịch'));
    }
    const report = await db().getCampaignEngagementAsync(id);
    if (!report) return error(tr('Không tìm thấy chiến dịch'));
    return success(report);
  },

  async getSendLogHandler(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');
    // Like IPC crm:getSendLog: a channel with no CRM history → empty
    const withCounts = !!params.opts?.withCounts;
    if (!getCRMChannelDecision(String(zaloId), 'history').allowed) {
      return success({ items: [], ...(withCounts ? { counts: { total: 0, sent: 0, failed: 0, byType: {}, byDay: [] } } : {}) });
    }
    const logs = withCounts && params.opts?.countsOnly ? [] : (await db().getSendLogAsync(zaloId, params.opts || {}) || []);
    return success({ items: logs, ...(withCounts ? { counts: await db().getSendLogCountsAsync(zaloId, params.opts || {}) } : {}) });
  },

  getQueueStatusHandler(employee: RegisteredEmployee, params: any): JsonResponse {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');
    // The queue status lives in CRMQueueService (like IPC crm:getQueueStatus). Previously it read app_settings
    // `queue_status_<id>`: a key nobody writes → employees always saw "stopped".
    const CRMQueueService = require('../../crm/CRMQueueService').default;
    return success(CRMQueueService.getInstance().getStatus(String(zaloId)));
  },

  async getCampaignStatsHandler(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');
    const limit = parseInt(params.limit) || 10;
    const stats = await db().getTopCampaignStatsAsync(zaloId, limit) || [];
    return success({ items: stats });
  },

  async getActivityStatsHandler(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');
    const stats = await db().getActivityStatsAsync(zaloId, parseInt(params.sinceTs) || 0, parseInt(params.untilTs) || Date.now());
    return success(stats);
  },

  // ═══════════════════════════════════════════════════════════════
  // MESSAGES — extended
  // ═══════════════════════════════════════════════════════════════

  async getUnreadCountHandler(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');
    const count = await db().getTotalUnreadAsync(zaloId);
    return success({ total: count || 0 });
  },

  async getMessagesByTypeHandler(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId || !params.threadId || !params.msgType) return error('Missing params');
    const limit = parseInt(params.limit) || 100;
    const msgs = await db().getMessagesByTypeAsync(zaloId, params.threadId, params.msgType, limit) || [];
    return success({ items: msgs });
  },

  // ═══════════════════════════════════════════════════════════════
  // QUICK MESSAGES — extended
  // ═══════════════════════════════════════════════════════════════

  getAllQuickMessagesHandler(employee: RegisteredEmployee, _params: any): JsonResponse {
    // Only quick messages of the assigned account (previously returned those of EVERY account on the Boss machine)
    const items = ownedByAccounts(db().getAllLocalQuickMessages() || [], assignedIds(employee));
    return success({ items });
  },

  // ═══════════════════════════════════════════════════════════════
  // LABELS — extended
  // ═══════════════════════════════════════════════════════════════

  async getThreadLabelsHandler(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId || !params.threadId) return error('Missing params');
    const labels = await db().getThreadLocalLabelsAsync(zaloId, params.threadId) || [];
    return success({ items: labels });
  },

  // ═══════════════════════════════════════════════════════════════
  // DRAFTS — extended
  // ═══════════════════════════════════════════════════════════════

  getSingleDraftHandler(employee: RegisteredEmployee, params: any): JsonResponse {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId || !params.threadId) return error('Missing params');
    const draft = db().getDraft(zaloId, params.threadId);
    return success(draft || null);
  },

  // ═══════════════════════════════════════════════════════════════
  // DASHBOARD / ANALYTICS
  // ═══════════════════════════════════════════════════════════════

  async getDashboardOverview(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');

    const overview = await db().getDashboardOverviewAsync(
      zaloId,
      params.sinceTs !== undefined ? Number(params.sinceTs) : undefined,
      params.untilTs !== undefined ? Number(params.untilTs) : undefined,
      params.threadType !== undefined ? Number(params.threadType) : undefined,
    );
    return success(overview);
  },

  async getMessageVolume(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');

    const data = await db().getMessageVolumeAsync(
      zaloId, parseInt(params.sinceTs) || 0, parseInt(params.untilTs) || Date.now(),
      params.granularity || 'day', params.threadType !== undefined ? parseInt(params.threadType) : undefined
    );
    return success(data);
  },

  async getPeakHours(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');

    const data = await db().getPeakHoursHeatmapAsync(
      zaloId, parseInt(params.sinceTs) || 0, parseInt(params.untilTs) || Date.now(),
      params.threadType !== undefined ? parseInt(params.threadType) : undefined
    );
    return success(data);
  },

  async getContactSegmentation(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');

    const data = await db().getContactSegmentationAsync(zaloId);
    return success(data);
  },

  async getCampaignComparison(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');

    const data = await db().getCampaignComparisonAsync(zaloId);
    return success(data);
  },

  async getOutreachStats(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');

    const data = await db().getOutreachStatsAsync(
      zaloId, parseInt(params.sinceTs) || 0, parseInt(params.untilTs) || Date.now(),
      params.granularity === 'hour' ? 'hour' : 'day',
    );
    return success(data);
  },

  async getFriendRequestAnalytics(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');

    const data = await db().getFriendRequestAnalyticsAsync(
      zaloId, parseInt(params.sinceTs) || 0, parseInt(params.untilTs) || Date.now()
    );
    return success(data);
  },

  async getContactGrowth(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');

    const data = await db().getContactGrowthAsync(
      zaloId, parseInt(params.sinceTs) || 0, parseInt(params.untilTs) || Date.now()
    );
    return success(data);
  },

  async getWorkflowAnalytics(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');

    const data = await db().getWorkflowAnalyticsAsync(
      zaloId, parseInt(params.sinceTs) || 0, parseInt(params.untilTs) || Date.now()
    );
    return success(data);
  },

  /** Several accounts in one query (Reports multi-select): a workflow shared by them counts once. */
  async getWorkflowAnalyticsMulti(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const accounts = assignedAnalyticsAccounts(employee, params.zaloIds);
    if ('error' in accounts) return error(accounts.error);

    const data = await db().getWorkflowAnalyticsAsync(
      accounts.ids, parseInt(params.sinceTs) || 0, parseInt(params.untilTs) || Date.now()
    );
    return success(data);
  },

  async getAIAnalytics(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const data = await db().getAIAnalyticsAsync(
      parseInt(params.sinceTs) || 0, parseInt(params.untilTs) || Date.now()
    );
    return success(data);
  },

  async getResponseTime(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');

    const data = await db().getResponseTimeStatsAsync(
      zaloId, parseInt(params.sinceTs) || 0, parseInt(params.untilTs) || Date.now(),
      params.threadType !== undefined ? parseInt(params.threadType) : undefined
    );
    return success(data);
  },

  /** Several accounts in one query (Reports multi-select): median / min / max over all their replies. */
  async getResponseTimeMulti(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const accounts = assignedAnalyticsAccounts(employee, params.zaloIds);
    if ('error' in accounts) return error(accounts.error);

    const data = await db().getResponseTimeStatsAsync(
      accounts.ids, parseInt(params.sinceTs) || 0, parseInt(params.untilTs) || Date.now(),
      params.threadType !== undefined ? parseInt(params.threadType) : undefined
    );
    return success(data);
  },

  async getLabelUsage(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const zaloId = params.zaloId || employee.assigned_accounts[0];
    if (!zaloId) return error('Missing zaloId');

    const data = await db().getLabelUsageAnalyticsAsync(
      zaloId, parseInt(params.sinceTs) || 0, parseInt(params.untilTs) || Date.now()
    );
    return success(data);
  },

  // ═══════════════════════════════════════════════════════════════
  // WORKFLOWS
  // ═══════════════════════════════════════════════════════════════

  // `Workflow` shape like IPC workflow:list (pageIds, nodes/edges parsed, enabled boolean; previously the raw row was returned
  // nodes_json/page_ids), and only shared workflows or workflows attached to an assigned account (same employee rule as workflowIpc)
  async getWorkflows(employee: RegisteredEmployee, _params: any): Promise<JsonResponse> {
    const assigned = assignedIds(employee);
    const workflows = (await db().getWorkflowsAsync() || []).map(workflowRowToDto).filter(wf => workflowVisibleToAccounts(wf, assigned));
    return success({ items: workflows });
  },

  getWorkflowById(employee: RegisteredEmployee, params: any): JsonResponse {
    if (!params.id) return error('Missing workflow id');
    const row = db().getWorkflowById(params.id);
    const wf = row ? workflowRowToDto(row) : null;
    return success(wf && workflowVisibleToAccounts(wf, assignedIds(employee)) ? wf : null);
  },

  async getWorkflowRunLogs(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const workflowId = params.workflowId || params.id;
    if (!workflowId) return error('Missing workflow id');
    // Run logs contain the message content of the page the workflow is attached to: the employee only sees workflows they may see (like getWorkflows)
    const row = db().getWorkflowById(workflowId);
    if (!row || !workflowVisibleToAccounts(workflowRowToDto(row), assignedIds(employee))) return error(tr('Không tìm thấy workflow'));
    const limit = Math.min(parseInt(params.limit) || 50, 200);
    const logs = await db().getWorkflowRunLogsAsync(workflowId, limit) || [];
    return success({ items: logs });
  },

  async getRecentRunLogs(employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const limit = Math.min(parseInt(params.limit) || 50, 200);
    // Same rule as getWorkflowRunLogs: only the runs of workflows the employee may see
    const assigned = assignedIds(employee);
    const visible = new Set((await db().getWorkflowsAsync() || []).map(workflowRowToDto).filter(wf => workflowVisibleToAccounts(wf, assigned)).map(wf => String(wf.id)));
    const logs = (await db().getRecentRunLogsAsync(200) || []).filter((log: any) => visible.has(String(log.workflow_id))).slice(0, limit);
    return success({ items: logs });
  },

  // ═══════════════════════════════════════════════════════════════
  // INTEGRATIONS
  // ═══════════════════════════════════════════════════════════════

  getIntegrations(employee: RegisteredEmployee, _params: any): JsonResponse {
    // Like IPC integration:list: the config WITHOUT credentials + the webhook port. Previously the raw row was returned
    // (credentials_encrypted: plain JSON when the machine has no safeStorage; settings is a string; enabled is a number).
    const { IntegrationRegistry } = require('../../integrations/IntegrationRegistry');
    return success({ items: IntegrationRegistry.listConfigs(), webhookPort: IntegrationRegistry.getWebhookPort() });
  },

  // ═══════════════════════════════════════════════════════════════
  // AI ASSISTANTS
  // ═══════════════════════════════════════════════════════════════

  getAiAssistants(_employee: RegisteredEmployee, _params: any): JsonResponse {
    const AIAssistantService = require('../../ai/AIAssistantService').default;
    const assistants = AIAssistantService.getInstance().listAssistants();
    const masked = assistants.map((a: any) => ({ ...a, apiKey: a.apiKey ? '***' : '' }));
    return success({ items: masked });
  },

  getAiAssistant(_employee: RegisteredEmployee, params: any): JsonResponse {
    const id = params.id || '';
    const AIAssistantService = require('../../ai/AIAssistantService').default;
    const assistant = AIAssistantService.getInstance().getAssistant(id);
    if (!assistant) return error(tr('Không tìm thấy trợ lý AI'));
    return success({ ...assistant, apiKey: assistant.apiKey ? '***' : '' });
  },

  getAiAssistantFiles(_employee: RegisteredEmployee, params: any): JsonResponse {
    const assistantId = params.assistantId || params.id || '';
    const AIAssistantService = require('../../ai/AIAssistantService').default;
    const files = AIAssistantService.getInstance().getFiles(assistantId) || [];
    return success({ items: files });
  },

  async getAiUsageStats(_employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const AIAssistantService = require('../../ai/AIAssistantService').default;
    const stats = await AIAssistantService.getInstance().getUsageStats({
      assistantId: params.assistantId,
      days: parseInt(params.days) || 30,
    }) || [];
    return success({ items: stats });
  },

  async getAiUsageLogs(_employee: RegisteredEmployee, params: any): Promise<JsonResponse> {
    const AIAssistantService = require('../../ai/AIAssistantService').default;
    const logs = await AIAssistantService.getInstance().getUsageLogs({
      assistantId: params.assistantId,
      limit: parseInt(params.limit) || 50,
    }) || [];
    return success({ items: logs });
  },

  getAiDefaultAssistant(_employee: RegisteredEmployee, _params: any): JsonResponse {
    const AIAssistantService = require('../../ai/AIAssistantService').default;
    const assistant = AIAssistantService.getInstance().getDefaultAssistant();
    if (!assistant) return success(null);
    return success({ ...assistant, apiKey: assistant.apiKey ? '***' : '' });
  },

  getAiAccountAssistant(_employee: RegisteredEmployee, params: any): JsonResponse {
    const zaloId = params.zaloId || '';
    const role = params.role || 'suggestion';
    const AIAssistantService = require('../../ai/AIAssistantService').default;
    const assistant = AIAssistantService.getInstance().getAssistantForAccount(zaloId, role as any);
    if (!assistant) return success({ assistant: null });
    return success({ assistant: { ...assistant, apiKey: assistant.apiKey ? '***' : '' } });
  },

  getAiAccountAssistants(_employee: RegisteredEmployee, params: any): JsonResponse {
    const zaloId = params.zaloId || '';
    const AIAssistantService = require('../../ai/AIAssistantService').default;
    const result = AIAssistantService.getInstance().getAccountAssistants(zaloId);
    return success(result);
  },

  // ERP: routes /api/query/erp/* + /api/command/erp/* run the erp:* IPC handlers (ErpRestRoutes + HttpRelayService.executeErpRest)
};

// ── Helper: extract a snippet from content JSON ─────────────────────────

function extractSnippet(contentRaw: any, query: string): string {
  try {
    const content = typeof contentRaw === 'string' ? JSON.parse(contentRaw) : contentRaw;
    const text = content?.text || content?.title || content?.caption || '';
    if (!text) return '';

    const idx = text.toLowerCase().indexOf(query.toLowerCase());
    if (idx === -1) return text.slice(0, 100);
    const start = Math.max(0, idx - 40);
    const end = Math.min(text.length, idx + query.length + 40);
    return (start > 0 ? '...' : '') + text.slice(start, end) + (end < text.length ? '...' : '');
  } catch {
    return String(contentRaw || '').slice(0, 100);
  }
}
