/**
 * Writing local quick messages from the chat window, for one account. Same rules as Settings → Quick messages
 * (planQuickMessageSave):
 *  - a changed keyword MOVES the message: the database finds a row by account + keyword, so the new row is written first and
 *    the old one is removed after it (a failure in between never loses the message);
 *  - a keyword that another message of the account already has is never written over without asking: nothing is saved and
 *    that message is returned;
 *  - the chat lists active messages only, so what is saved here is switched on.
 *
 * No React / IPC: the accessor is DataAccessor in the app, a fake in src/__tests__/chat/quickMessageSave.test.ts.
 */

import { tr } from '../../../../shared/i18n';
import { mediaFileName, planQuickMessageSave, qmContentSignature, type QMMediaFile, type QMRow } from './quickMessageAccounts';

export interface QuickMessageAccessor {
  getAllLocalQuickMessages: () => Promise<any>;
  upsertLocalQuickMessage: (params: { zaloId: string; item: { keyword: string; title: string; media?: any } }) => Promise<any>;
  deleteLocalQuickMessage: (params: { zaloId: string; id: number }) => Promise<any>;
  setLocalQMActive: (params: { id: number; isActive: number }) => Promise<any>;
  setLocalQMOrder: (params: { id: number; order: number }) => Promise<any>;
  /** Employee machine: copies the file to Boss. Boss / standalone: returns the path unchanged. */
  uploadMediaFile: (filePath: string, zaloId?: string) => Promise<{ success: boolean; bossPath?: string; error?: string }>;
}

export interface QuickMessageDraft {
  keyword: string;
  title: string;
  localFiles?: QMMediaFile[];
  /** Paths that came with the opened message (already stored): only new picks are uploaded. */
  storedPaths?: string[];
  /** Zalo-style pictures of a message synced from Zalo, kept while no local file is attached (a row stores one or the other). */
  zaloMedia?: any;
}

export interface QuickMessageSaveOptions {
  /** Row of the message opened for editing, absent when creating. */
  editingId?: number;
  /** The person chose to write over the message that has the keyword. */
  overwrite?: boolean;
}

/** The message that already has the keyword. */
export interface QuickMessageKeywordOwner {
  keyword: string;
  title: string;
  isActive: boolean;
}

async function readAccountRows(accessor: QuickMessageAccessor, zaloId: string): Promise<QMRow[]> {
  const res = await accessor.getAllLocalQuickMessages();
  // A list that could not be read is not an empty one: writing without it could land on another message
  if (!res?.success || !Array.isArray(res.items)) throw new Error(res?.error || tr('Lỗi tải tin nhắn nhanh'));
  return res.items.filter((row: QMRow) => row.owner_zalo_id === zaloId);
}

function assertDone(res: any, fallback: string): void {
  if (!res?.success) throw new Error(res?.error || fallback);
}

const isActive = (row: QMRow): boolean => (row.is_active ?? 1) === 1;

/** Creates or updates one local quick message. `takenBy` set: another message has the keyword and nothing was written. */
export async function saveLocalQuickMessage(
  accessor: QuickMessageAccessor,
  zaloId: string,
  draft: QuickMessageDraft,
  options: QuickMessageSaveOptions = {},
): Promise<{ takenBy?: QuickMessageKeywordOwner }> {
  const { keyword, title, localFiles = [] } = draft;
  const zaloMedia = localFiles.length ? null : draft.zaloMedia;
  const rows = await readAccountRows(accessor, zaloId);
  // By id: its keyword may have been changed in Settings or by an employee while the dialog was open
  const opened = options.editingId === undefined ? undefined : rows.find(row => row.id === options.editingId);

  const plan = planQuickMessageSave({
    items: rows,
    keyword,
    signature: qmContentSignature(title, localFiles, zaloMedia),
    selected: [zaloId],
    original: opened ? { keyword: opened.keyword, members: [zaloId] } : null,
    conflictMode: options.overwrite ? 'overwrite' : 'skip',
  });
  const action = plan.actions[0];
  if (!action) {
    const owner = plan.conflicts[0];
    return { takenBy: { keyword, title: owner.message?.title || '', isActive: isActive(owner) } };
  }

  const stored = new Set(draft.storedPaths ?? []);
  const files: QMMediaFile[] = [];
  for (const file of localFiles) {
    if (stored.has(file.path)) {
      files.push(file);
      continue;
    }
    const up = await accessor.uploadMediaFile(file.path, zaloId);
    if (!up?.success || !up.bossPath) {
      throw new Error(tr('Không tải được {{v1}}{{v2}}', { v1: mediaFileName(file.path), v2: up?.error ? `: ${up.error}` : '' }));
    }
    files.push({ ...file, path: up.bossPath });
  }

  const media = files.length ? { localFiles: files } : zaloMedia || undefined;
  const saved = await accessor.upsertLocalQuickMessage({ zaloId, item: { keyword, title, media } });
  assertDone(saved, tr('Lưu thất bại'));

  const written = rows.find(row => row.id === action.targetRowId);
  if (written && !isActive(written)) {
    assertDone(await accessor.setLocalQMActive({ id: written.id, isActive: 1 }), tr('Lưu thất bại'));
  }
  const newId: number | undefined = saved.id ?? saved.data?.id;
  if (action.carry?.sortOrder && newId) {
    // Its place in the settings list. The message itself is saved, so a failure here is not reported.
    try { await accessor.setLocalQMOrder({ id: newId, order: action.carry.sortOrder }); } catch { /* keeps the default place */ }
  }
  if (action.deleteRowId !== undefined) {
    assertDone(await accessor.deleteLocalQuickMessage({ zaloId, id: action.deleteRowId }), tr('Không gỡ được bản cũ'));
  }
  return {};
}

/** "Thêm vào" of the Zalo sync: adds the keywords the account does not have, its own messages stay as they are. Returns how many were added. */
export async function addMissingQuickMessages(
  accessor: Pick<QuickMessageAccessor, 'getAllLocalQuickMessages' | 'upsertLocalQuickMessage'>,
  zaloId: string,
  items: Array<{ keyword: string; title: string; media?: any }>,
): Promise<number> {
  const existing = new Set((await readAccountRows(accessor as QuickMessageAccessor, zaloId)).map(row => row.keyword));
  let added = 0;
  for (const item of items) {
    if (existing.has(item.keyword)) continue;
    assertDone(await accessor.upsertLocalQuickMessage({ zaloId, item }), tr('Lưu thất bại'));
    existing.add(item.keyword);
    added += 1;
  }
  return added;
}
