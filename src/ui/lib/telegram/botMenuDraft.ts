/**
 * Unsaved edits of a bot's command menu: the rows on screen, the Menu button and the answers typed so far. Nothing reaches
 * Telegram or a workflow before "Cập nhật lên Telegram" (store/telegram/botMenuStore).
 * Pure functions, tested in src/__tests__/telegram/botMenuDraft.test.ts.
 */
import {
  menuSignature, privateList, sameButton, sameCommands, sameListKey,
  type BotMenuButton, type BotMenuCommand, type BotMenuListKey, type BotMenuSnapshot,
} from '../../../shared/telegram/botMenu';
import type { ReplyChanges } from '@/lib/workflow/botMenuWorkflow';

/** Sent by Telegram itself when a customer opens the bot for the first time and taps "Bắt đầu". */
export const START_COMMAND = 'start';

export interface BotMenuRow {
  /** Key of the row on screen: stays the same when the command changes. */
  id: string;
  command: string;
  /** What the customer reads. */
  title: string;
  /** Command on Telegram when the edit started; null = added since. */
  origin: string | null;
  /** Set by another program; written back as it was. */
  is_ephemeral?: boolean;
  /** Answer typed here; undefined = not touched. */
  reply?: string;
}

export interface BotMenuDraft {
  /** The read this edit started from. */
  base: BotMenuSnapshot;
  rows: BotMenuRow[];
  /** Commands taken off the menu since: their plain answers go with them. */
  removed: string[];
  /** Answer to "Bắt đầu" while /start is not an item of the menu; undefined = not touched. */
  startReply?: string;
  button: BotMenuButton;
  /** Lists of one language to delete, so every customer sees this menu. */
  clear: BotMenuListKey[];
}

const baseCommands = (draft: Pick<BotMenuDraft, 'base'>): BotMenuCommand[] => privateList(draft.base.lists)?.commands ?? [];

export function rowsOf(commands: readonly BotMenuCommand[]): BotMenuRow[] {
  return commands.map(({ command, description, is_ephemeral }) => ({
    id: command, command, title: description, origin: command, ...(is_ephemeral ? { is_ephemeral } : {}),
  }));
}

export function draftFrom(snapshot: BotMenuSnapshot): BotMenuDraft {
  return { base: snapshot, rows: rowsOf(privateList(snapshot.lists)?.commands ?? []), removed: [], button: snapshot.button, clear: [] };
}

/** The list to write. */
export function draftCommands(draft: BotMenuDraft): BotMenuCommand[] {
  return draft.rows.map(({ command, title, is_ephemeral }) =>
    (is_ephemeral ? { command, description: title, is_ephemeral } : { command, description: title }));
}

/** Something to write to Telegram. */
export function menuChanged(draft: BotMenuDraft): boolean {
  return draft.clear.length > 0 || !sameCommands(baseCommands(draft), draftCommands(draft)) || !sameButton(draft.base.button, draft.button);
}

/** Edits of the answers, for applyMenuReplies. */
export function replyChanges(draft: BotMenuDraft): ReplyChanges {
  const { rows, startReply } = draft;
  const now = new Set(rows.map((row) => row.command));
  return {
    set: [
      ...rows.flatMap((row) => (row.reply === undefined ? [] : [{ command: row.command, text: row.reply }])),
      ...(startReply === undefined || now.has(START_COMMAND) ? [] : [{ command: START_COMMAND, text: startReply }]),
    ],
    rename: rows.flatMap((row) => (row.origin && row.origin !== row.command ? [{ from: row.origin, to: row.command }] : [])),
    // "Bắt đầu" is sent whether or not /start is in the menu: its answer stays
    remove: draft.removed.filter((command) => command !== START_COMMAND && !now.has(command)),
  };
}

export function repliesChanged(draft: BotMenuDraft): boolean {
  const { set, rename, remove } = replyChanges(draft);
  return set.length + rename.length + remove.length > 0;
}

export const isDirty = (draft: BotMenuDraft): boolean => menuChanged(draft) || repliesChanged(draft);

export interface RowEdit {
  /** null = a new row at the end. */
  id: string | null;
  command: string;
  title: string;
  /** undefined = leave the answer as it is. */
  reply?: string;
}

export function upsertRow(draft: BotMenuDraft, edit: RowEdit, newId: () => string): BotMenuDraft {
  const { id, command, title } = edit;
  const reply = edit.reply === undefined ? {} : { reply: edit.reply };
  if (id !== null) {
    return { ...draft, rows: draft.rows.map((row) => (row.id === id ? { ...row, command, title, ...reply } : row)) };
  }
  // Taken off a moment ago and added again: the same item, only moved
  const origin = draft.removed.includes(command) ? command : null;
  const started = command === START_COMMAND && edit.reply === undefined && draft.startReply !== undefined ? { reply: draft.startReply } : {};
  return {
    ...draft,
    rows: [...draft.rows, { id: newId(), command, title, origin, ...started, ...reply }],
    removed: draft.removed.filter((item) => item !== command),
    ...(command === START_COMMAND ? { startReply: undefined } : {}),
  };
}

export function removeRow(draft: BotMenuDraft, id: string): BotMenuDraft {
  const row = draft.rows.find((item) => item.id === id);
  if (!row) return draft;
  return {
    ...draft,
    rows: draft.rows.filter((item) => item !== row),
    removed: row.origin ? [...draft.removed, row.origin] : draft.removed,
    ...(row.command === START_COMMAND && row.reply !== undefined ? { startReply: row.reply } : {}),
  };
}

/** Starts the list over. */
export function removeAllRows(draft: BotMenuDraft): BotMenuDraft {
  return draft.rows.reduce((next, row) => removeRow(next, row.id), draft);
}

/** Moves a row to `index`, counted without the row itself. */
export function moveRow(draft: BotMenuDraft, id: string, index: number): BotMenuDraft {
  const from = draft.rows.findIndex((row) => row.id === id);
  if (from < 0) return draft;
  const rows = draft.rows.filter((row) => row.id !== id);
  const to = Math.max(0, Math.min(index, rows.length));
  if (to === from) return draft;
  rows.splice(to, 0, draft.rows[from]);
  return { ...draft, rows };
}

/** Replaces the whole list with one that exists already (a menu of another language, the last one Deplao wrote). */
export function replaceCommands(draft: BotMenuDraft, commands: readonly BotMenuCommand[], button = draft.button): BotMenuDraft {
  const before = new Map(draft.rows.map((row) => [row.command, row]));
  const known = new Set([...draft.removed, ...draft.rows.flatMap((row) => row.origin ?? [])]);
  const rows = rowsOf(commands).map((row): BotMenuRow => {
    const old = before.get(row.command);
    return { ...row, origin: old?.origin ?? (known.has(row.command) ? row.command : null), ...(old?.reply === undefined ? {} : { reply: old.reply }) };
  });
  return { ...draft, button, rows, removed: [...known].filter((command) => !rows.some((row) => row.origin === command)) };
}

/** Marks the lists of single languages for deletion (every customer then sees this menu). */
export function clearLists(draft: BotMenuDraft, keys: readonly BotMenuListKey[]): BotMenuDraft {
  return { ...draft, clear: [...draft.clear, ...keys.filter((key) => !draft.clear.some((other) => sameListKey(key, other)))] };
}

/** Gives up the edit of the menu for what is on Telegram now; answers typed for items that are still there stay. */
export function takeCurrent(draft: BotMenuDraft, snapshot: BotMenuSnapshot): BotMenuDraft {
  const typed = new Map(draft.rows.flatMap((row): Array<[string, string]> => (row.reply === undefined ? [] : [[row.command, row.reply]])));
  if (draft.startReply !== undefined) typed.set(START_COMMAND, draft.startReply);
  const now = draftFrom(snapshot);
  const listed = now.rows.some((row) => row.command === START_COMMAND);
  return {
    ...now,
    rows: now.rows.map((row) => (typed.has(row.command) ? { ...row, reply: typed.get(row.command) } : row)),
    ...(!listed && typed.has(START_COMMAND) ? { startReply: typed.get(START_COMMAND) } : {}),
  };
}

/** Goes on from a newer read: what is on Telegram already no longer counts as an edit. */
export function adoptBase(draft: BotMenuDraft, snapshot: BotMenuSnapshot): BotMenuDraft {
  return { ...draft, base: snapshot, clear: draft.clear.filter((key) => snapshot.lists.some((list) => sameListKey(list, key))) };
}

/**
 * A newer read arrived while editing. Same menu → the edit goes on from it; a different one → the edit keeps its old base,
 * and saving then asks which version to keep.
 */
export function rebase(draft: BotMenuDraft, snapshot: BotMenuSnapshot): BotMenuDraft {
  return menuSignature(snapshot) === menuSignature(draft.base) ? adoptBase(draft, snapshot) : draft;
}
