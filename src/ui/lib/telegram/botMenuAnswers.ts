/**
 * What the bot says for each item of its menu, as the menu editor shows it: the text typed here, a workflow of the user's, or
 * nothing yet. Looks through an unsaved edit: a renamed item still has its answer under the old command until it is saved.
 * Pure functions, tested in src/__tests__/telegram/botMenuAnswers.test.ts.
 */
import { findCommandHandlers, fullHandlers, type BotWorkflow, type CommandHandler } from '@/lib/workflow/botMenuWorkflow';
import { START_COMMAND, type BotMenuDraft, type BotMenuRow } from './botMenuDraft';

type AnsweredRow = Pick<BotMenuRow, 'command' | 'origin' | 'reply'>;

/** "Khách bấm Bắt đầu" as a row: shown on its own while /start is not an item of the menu. */
export function startRow(draft: BotMenuDraft): AnsweredRow | null {
  if (draft.rows.some((row) => row.command === START_COMMAND)) return null;
  const renamed = draft.rows.some((row) => row.origin === START_COMMAND);
  return { command: START_COMMAND, origin: renamed ? null : START_COMMAND, reply: draft.startReply };
}

/** Workflows that will answer the row once the edit is saved. */
export function rowHandlers(workflows: readonly BotWorkflow[], accountId: string, draft: BotMenuDraft, row: AnsweredRow): CommandHandler[] {
  const handlers = findCommandHandlers(workflows, accountId, row.command);
  if (row.origin && row.origin !== row.command) {
    // The answer moves along with the new name
    const moving = findCommandHandlers(workflows, accountId, row.origin).filter((handler) => handler.menu);
    if (moving.length) return [...moving, ...handlers.filter((handler) => !handler.menu)];
  }
  // The answer stored under this command belongs to an item that was renamed
  const leaving = draft.rows.some((other) => other.origin === row.command && other.command !== row.command);
  return leaving && row.origin !== row.command ? handlers.filter((handler) => !handler.menu) : handlers;
}

export type MenuAnswer =
  | { kind: 'none' }
  | {
    kind: 'text';
    text: string;
    /** Has buttons or steps after it in the workflow. */
    extended: boolean;
    /** The menu workflow is switched off: nobody gets it. */
    off: boolean;
    /** The user narrowed the menu workflow down to some people or chats. */
    limited: boolean;
  }
  | { kind: 'workflow'; handler: CommandHandler };

export interface RowAnswer {
  answer: MenuAnswer;
  /** Two or more workflows that all answer every customer. */
  twice: string[];
}

export function rowAnswer(handlers: readonly CommandHandler[], typed: string | undefined): RowAnswer {
  const menu = handlers.find((handler) => handler.menu);
  const others = handlers.filter((handler) => !handler.menu);
  const text = typed !== undefined && !(menu && !menu.reply) ? typed : menu?.reply?.text ?? '';
  let answer: MenuAnswer = { kind: 'none' };
  if (text.trim()) {
    answer = { kind: 'text', text, extended: !!menu?.reply?.extended, off: !!menu && !menu.enabled, limited: !!menu?.limited };
  } else if (menu && !menu.reply) {
    answer = { kind: 'workflow', handler: menu };
  } else if (others.length) {
    answer = { kind: 'workflow', handler: others[0] };
  }
  const own = answer.kind === 'text' && !answer.off && !answer.limited ? [menu?.name ?? ''] : [];
  // The menu workflow counts only for steps built in it: its text is the one above, or was emptied in this edit
  const names = [...own, ...fullHandlers(menu && !menu.reply ? handlers : others).map((handler) => handler.name)];
  return { answer, twice: names.length > 1 ? names : [] };
}

/** The answer part of an item's form. */
export interface ReplyField {
  /**
   * type: a text can be typed here. steps: the item runs steps the user built in the menu workflow. other: another workflow
   * answers every customer, so no second text is asked for (one that is there already can still be edited or emptied).
   */
  mode: 'type' | 'steps' | 'other';
  text: string;
  /** Has buttons or steps after it in the workflow: it cannot be emptied here. */
  extended: boolean;
  menu?: CommandHandler;
  /** Another workflow that takes the command; one that answers everybody comes first. */
  other?: CommandHandler;
}

export function replyField(handlers: readonly CommandHandler[], typed: string | undefined): ReplyField {
  const menu = handlers.find((handler) => handler.menu);
  const other = handlers.find((handler) => !handler.menu);
  const stored = menu?.reply?.text ?? '';
  const mode = menu && !menu.reply ? 'steps'
    : other?.enabled && !other.limited && typed === undefined && !stored.trim() ? 'other' : 'type';
  return { mode, text: typed ?? stored, extended: !!menu?.reply?.extended, menu, other };
}

/** What to save of a typed text: undefined = leave the answer as it is. `before` = typed earlier in the same edit. */
export function typedReply(field: ReplyField, typed: string | undefined, before: string | undefined): string | undefined {
  if (field.mode !== 'type' || typed === undefined) return undefined;
  const text = typed.trim();
  return before === undefined && text === (field.menu?.reply?.text ?? '').trim() ? undefined : text;
}
