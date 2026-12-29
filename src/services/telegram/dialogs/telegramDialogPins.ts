/**
 * telegramDialogPins: the account's pinned chats of the Telegram main list, and the "Khác" (archived) repairs that need them.
 *
 * Telegram's messages.getDialogs for the archive (folder_id 1) also returns the MAIN list's pinned chats on its first page unless
 * exclude_pinned is set (the official apps always set it and read pinned chats with messages.getPinnedDialogs). An archive pass
 * that took every chat of that page as archived moved pinned groups / channels to "Khác", where they stayed: a later listing of
 * the main list carries no folder id, so it keeps the stored folder.
 *
 * Pure DB helpers (no GramJS): TelegramUserListener reads Telegram and calls these.
 */

export interface DialogPinsDb {
  query<T = any>(sql: string, params?: any[]): T[];
  queryAsync<T = any>(sql: string, params?: any[], lane?: 'open' | 'heavy'): Promise<T[]>;
  run(sql: string, params?: any[]): unknown;
  getSetting(key: string): string | null;
  setSetting(key: string, value: string): void;
}

/** Settings key of the saved pinned list: the conversation list shows the pins before Telegram connects. */
export function telegramPinsSettingKey(accountId: string): string {
  return `telegram_pinned_dialogs_${accountId}`;
}

/** Chat ids of a messages.getPinnedDialogs result in Telegram's order (top first). Folder rows (the Archive row) are skipped. */
export function pinnedDialogIds(result: any, chatIdOf: (peer: any) => string): string[] {
  const ids: string[] = [];
  for (const dialog of result?.dialogs || []) {
    if (!dialog?.peer || dialog.className === 'DialogFolder') continue;
    const id = String(chatIdOf(dialog.peer) || '');
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** The saved pinned list ([] when none or unreadable). */
export function loadTelegramPins(db: DialogPinsDb, accountId: string): string[] {
  try {
    const parsed = JSON.parse(db.getSetting(telegramPinsSettingKey(accountId)) || '[]');
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

/** Save the pinned list; false when it did not change (no list refresh needed). */
export function saveTelegramPins(db: DialogPinsDb, accountId: string, ids: readonly string[]): boolean {
  const next = JSON.stringify(ids);
  if (db.getSetting(telegramPinsSettingKey(accountId)) === next) return false;
  db.setSetting(telegramPinsSettingKey(accountId), next);
  return true;
}

const ID_CHUNK = 400;

/**
 * Rows of these chats stored as archived go back to the main list (out of "Khác" unless the account is no longer a member).
 * Returns the chat ids that changed.
 */
export function releaseFromArchive(db: DialogPinsDb, accountId: string, chatIds: readonly string[]): string[] {
  const changed: string[] = [];
  const now = Date.now();
  for (let index = 0; index < chatIds.length; index += ID_CHUNK) {
    const chunk = chatIds.slice(index, index + ID_CHUNK);
    const marks = chunk.map(() => '?').join(',');
    const archived = db.query<{ contact_id: string }>(
      `SELECT contact_id FROM contacts
       WHERE owner_zalo_id = ? AND channel = 'telegram_user' AND contact_id IN (${marks})
         AND (telegram_folder_id = 1 OR telegram_archived = 1)`,
      [accountId, ...chunk],
    ).map(row => String(row.contact_id));
    if (archived.length === 0) continue;
    db.run(
      `UPDATE contacts
       SET telegram_folder_id = 0, telegram_archived = 0,
           is_in_others = CASE WHEN COALESCE(telegram_membership_state, 'member') = 'member' THEN 0 ELSE is_in_others END,
           telegram_state_updated_at = ?
       WHERE owner_zalo_id = ? AND channel = 'telegram_user' AND contact_id IN (${archived.map(() => '?').join(',')})`,
      [now, accountId, ...archived],
    );
    changed.push(...archived);
  }
  return changed;
}

/**
 * Chats stored as archived that a COMPLETE archive listing does not contain (unarchived while Deplao was closed, or a pinned chat
 * an earlier archive pass took as archived) go back to the main list. `archivedIds` = the archive listing without the main list's
 * pinned chats; `listedIds` = every chat the account still has (main or archive listing): rows of other chats are left alone.
 * Reads every conversation of the account: in the read worker.
 */
export async function releaseUnlistedArchived(
  db: DialogPinsDb,
  accountId: string,
  archivedIds: ReadonlySet<string>,
  listedIds: ReadonlySet<string>,
): Promise<string[]> {
  const archived = await db.queryAsync<{ contact_id: string }>(
    `SELECT contact_id FROM contacts
     WHERE owner_zalo_id = ? AND channel = 'telegram_user' AND (telegram_folder_id = 1 OR telegram_archived = 1)`,
    [accountId], 'heavy',
  );
  const stale = archived.map(row => String(row.contact_id)).filter(id => listedIds.has(id) && !archivedIds.has(id));
  return releaseFromArchive(db, accountId, stale);
}
