/**
 * Command menu of a Telegram bot (Bot API setMyCommands / setChatMenuButton): pure rules shared by main and the UI
 * (tested in src/__tests__/telegram/telegramBotMenu.test.ts).
 *
 * Telegram keeps several command lists, one per scope and language, and never merges them: a chat shows the first list
 * that is set. Private chat: all_private_chats + language, all_private_chats, default + language, default. Groups:
 * all_group_chats, then default. So a list set by BotFather can be hidden by one another program set for a scope or a
 * language; privateList / overridingLists tell which one customers really see.
 */
import { tr } from '../i18n';

/** Bot API limits. */
export const BOT_COMMAND_MAX = 32;
export const BOT_COMMAND_TITLE_MAX = 256;
export const BOT_MENU_MAX = 100;

export type BotMenuScope = 'default' | 'all_private_chats' | 'all_group_chats' | 'all_chat_administrators';

export interface BotMenuCommand {
  /** Without "/": lower case letters, digits, underscores. */
  command: string;
  /** What the customer reads in the list. */
  description: string;
  /** Bot API flag set by another program; written back unchanged. */
  is_ephemeral?: boolean;
}

export interface BotMenuListKey {
  scope: BotMenuScope;
  /** Two-letter code; '' = every customer without a list of their own language. */
  language: string;
}

export interface BotMenuList extends BotMenuListKey {
  commands: BotMenuCommand[];
}

/** Button next to the message box. 'default' = never set, Telegram opens the command list. */
export type BotMenuButton = { type: 'default' } | { type: 'commands' } | { type: 'web_app'; text: string; url: string };

/** The menu as Deplao wrote it last: tells when another program changed it since, and lets the user take it back. */
export interface BotMenuSaved {
  commands: BotMenuCommand[];
  button: BotMenuButton;
  at: number;
}

/** The last change of the Menu button made here, kept while Telegram can still answer with one it replaced. */
export interface BotMenuButtonWrite {
  button: BotMenuButton;
  replaced: BotMenuButton[];
  at: number;
}

export interface BotMenuSnapshot {
  /** The lists that are set (an unset one is left out). */
  lists: BotMenuList[];
  button: BotMenuButton;
  /** When Telegram was read (ms). */
  readAt: number;
  lastSaved?: BotMenuSaved;
  buttonWrite?: BotMenuButtonWrite;
}

/** Languages checked for a list of their own. The Bot API has no call that names the languages in use. */
export const BOT_MENU_LANGUAGES = ['vi', 'en', 'zh'] as const;

/** Every list Deplao reads: the ones private chats use (with languages), then the group ones. */
export const BOT_MENU_READS: readonly BotMenuListKey[] = [
  { scope: 'default', language: '' },
  { scope: 'all_private_chats', language: '' },
  ...BOT_MENU_LANGUAGES.flatMap((language): BotMenuListKey[] => [
    { scope: 'all_private_chats', language },
    { scope: 'default', language },
  ]),
  { scope: 'all_group_chats', language: '' },
  { scope: 'all_chat_administrators', language: '' },
];

export function sameListKey(a: BotMenuListKey, b: BotMenuListKey): boolean {
  return a.scope === b.scope && a.language === b.language;
}

function listAt(lists: readonly BotMenuList[], scope: BotMenuScope, language = ''): BotMenuList | null {
  return lists.find((list) => list.scope === scope && list.language === language && list.commands.length > 0) ?? null;
}

/** The list a customer sees in a private chat with the bot ('' = a customer whose language has no list of its own). */
export function privateList(lists: readonly BotMenuList[], language = ''): BotMenuList | null {
  return (language ? listAt(lists, 'all_private_chats', language) : null)
    ?? listAt(lists, 'all_private_chats')
    ?? (language ? listAt(lists, 'default', language) : null)
    ?? listAt(lists, 'default');
}

/** Lists that customers of one language see in place of the general private-chat list. */
export function overridingLists(lists: readonly BotMenuList[]): BotMenuList[] {
  const languages = [...new Set(lists.map((list) => list.language).filter(Boolean))];
  return languages.flatMap((language) => {
    const seen = privateList(lists, language);
    return seen && seen.language === language ? [seen] : [];
  });
}

/** Every list to delete so that all customers see the general one (deleting a list can uncover the next in line). */
export function listsToMerge(lists: readonly BotMenuList[]): BotMenuListKey[] {
  const gone: BotMenuListKey[] = [];
  for (;;) {
    const next = overridingLists(lists.filter((list) => !gone.some((key) => sameListKey(key, list))));
    if (!next.length) return gone;
    gone.push(...next.map(({ scope, language }) => ({ scope, language })));
  }
}

/** What group members see: the same list as private chats, no list at all, or another one. */
export function groupMenu(lists: readonly BotMenuList[]): { kind: 'same' | 'none' | 'other'; commands: BotMenuCommand[] } {
  const inGroups = listAt(lists, 'all_group_chats') ?? listAt(lists, 'default');
  const main = privateList(lists);
  if (!inGroups) return { kind: main ? 'none' : 'same', commands: [] };
  return { kind: main && sameCommands(main.commands, inGroups.commands) ? 'same' : 'other', commands: inGroups.commands };
}

export function sameCommands(a: readonly BotMenuCommand[], b: readonly BotMenuCommand[]): boolean {
  return a.length === b.length && a.every((item, index) =>
    item.command === b[index].command && item.description === b[index].description && !!item.is_ephemeral === !!b[index].is_ephemeral);
}

/** One spelling per link: Telegram gives it back in its own ("https://shop.vn" → "https://shop.vn/"). */
function linkForm(url: string): string {
  try { return new URL(url.trim()).href; } catch { return url.trim(); }
}

/** An unset button and a "commands" button do the same thing in every client. */
export function sameButton(a: BotMenuButton, b: BotMenuButton): boolean {
  if (a.type === 'web_app' || b.type === 'web_app') {
    return a.type === 'web_app' && b.type === 'web_app' && a.text === b.text && linkForm(a.url) === linkForm(b.url);
  }
  return true;
}

/** getChatMenuButton goes on answering with the replaced button after a change (seen: 80 seconds to a few minutes). */
export const BUTTON_SETTLE_MS = 10 * 60_000;

/** The write while it still matters, else undefined. */
export function recentButtonWrite(write: BotMenuButtonWrite | undefined, now: number): BotMenuButtonWrite | undefined {
  return write && now - write.at <= BUTTON_SETTLE_MS ? write : undefined;
}

/** One more change: the buttons replaced shortly before can come back in a read too. */
export function nextButtonWrite(before: BotMenuButton, button: BotMenuButton, earlier: BotMenuButtonWrite | undefined, now: number): BotMenuButtonWrite {
  return { button, replaced: [...(recentButtonWrite(earlier, now)?.replaced ?? []), before], at: now };
}

/** The button customers get: the one read, unless that is one replaced here a moment ago. */
export function settledButton(read: BotMenuButton, write: BotMenuButtonWrite | undefined, now: number): BotMenuButton {
  const recent = recentButtonWrite(write, now);
  return recent?.replaced.some((old) => sameButton(old, read)) ? recent.button : read;
}

/** Deplao's last version when the menu on Telegram is no longer that one, else null. */
export function replacedMenu(snapshot: BotMenuSnapshot): BotMenuSaved | null {
  const { lastSaved } = snapshot;
  if (!lastSaved) return null;
  const now = privateList(snapshot.lists)?.commands ?? [];
  return sameCommands(now, lastSaved.commands) && sameButton(snapshot.button, lastSaved.button) ? null : lastSaved;
}

/** Fingerprint of what the editor changes; two reads with the same one mean nobody else edited the menu in between. */
export function menuSignature(snapshot: Pick<BotMenuSnapshot, 'lists' | 'button'>): string {
  const main = privateList(snapshot.lists);
  return JSON.stringify([
    main?.scope ?? 'default',
    (main?.commands ?? []).map((item) => [item.command, item.description, item.is_ephemeral ? 1 : 0]),
    snapshot.button.type === 'web_app' ? [snapshot.button.text, linkForm(snapshot.button.url)] : [],
  ]);
}

// ─── Names and commands ───────────────────────────────────────────────────

const stripAccents = (text: string): string =>
  text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toLowerCase();

/** Cut to the limit, at a word end when there is one. */
function fitCommand(name: string, max = BOT_COMMAND_MAX): string {
  if (name.length <= max) return name;
  const cut = name.slice(0, max);
  const whole = name[max] === '_' ? cut : cut.replace(/_[^_]*$/, '');
  return (whole || cut).replace(/_+$/, '');
}

/** "Bảng giá" → bang_gia. A name without Latin letters (or one that is taken) gets a number. '' for an empty name. */
export function commandFromTitle(title: string, taken: Iterable<string> = []): string {
  if (!title.trim()) return '';
  const used = new Set(taken);
  let name = stripAccents(title).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  // Deplao (and Telegram's own examples) only know commands that start with a letter
  if (name && !/^[a-z]/.test(name)) name = `menu_${name}`;
  name = fitCommand(name);
  if (name && !used.has(name)) return name;
  const base = name || 'menu';
  for (let n = name ? 2 : 1; ; n += 1) {
    const candidate = `${fitCommand(base, BOT_COMMAND_MAX - String(n).length - 1)}_${n}`;
    if (!used.has(candidate)) return candidate;
  }
}

/** A command as someone types it ("/Bảng giá", "/start@ShopBot") → the form Telegram accepts, as far as possible. */
export function cleanCommand(text: string): string {
  return stripAccents(text.trim().replace(/^\/+/, '').replace(/@\w*$/, ''))
    .replace(/[\s-]+/g, '_').replace(/^_+|_+$/g, '');
}

/** Why the command cannot be used, or null. `taken` = the other commands of the menu. */
export function commandProblem(command: string, taken: Iterable<string> = []): string | null {
  if (!command) return tr('Nhập lệnh, ví dụ bang_gia');
  if (/[^a-z0-9_]/.test(command)) return tr('Lệnh chỉ gồm chữ thường không dấu, số và dấu _');
  if (!/^[a-z]/.test(command)) return tr('Lệnh phải bắt đầu bằng chữ cái');
  if (command.length > BOT_COMMAND_MAX) return tr('Lệnh dài tối đa {{max}} ký tự', { max: BOT_COMMAND_MAX });
  if (new Set(taken).has(command)) return tr('Menu đã có lệnh /{{command}}', { command });
  return null;
}

/** Why Telegram would refuse the web page of the Menu button, or null. */
export function menuUrlProblem(url: string): string | null {
  const text = url.trim();
  if (!text) return tr('Dán link trang web cần mở');
  let parsed: URL | null = null;
  try { parsed = new URL(text); } catch { /* reported below */ }
  if (!parsed || parsed.protocol !== 'https:' || !parsed.hostname.includes('.')) {
    return tr('Link phải bắt đầu bằng https://');
  }
  return null;
}

/** What is missing before the Menu button can be written ({} = nothing). */
export function menuButtonProblems(button: BotMenuButton): { text?: string; url?: string } {
  if (button.type !== 'web_app') return {};
  const url = menuUrlProblem(button.url);
  return { ...(button.text.trim() ? {} : { text: tr('Nhập chữ hiện trên nút') }), ...(url ? { url } : {}) };
}

/** Names of the items on one line; a long menu ends with how many more there are. */
export function menuNames(commands: readonly Pick<BotMenuCommand, 'description'>[], max = 6): string {
  const names = commands.slice(0, max).map((item) => item.description).join(', ');
  const more = commands.length - max;
  return more > 0 ? tr('{{names}} và {{count}} mục khác', { names, count: more }) : names;
}

/** Name of a list's language inside a sentence. */
export function menuLanguageName(language: string): string {
  if (language === 'vi') return tr('tiếng Việt');
  if (language === 'en') return tr('tiếng Anh');
  if (language === 'zh') return tr('tiếng Trung');
  return language;
}

// ─── Reading Bot API answers ──────────────────────────────────────────────

/** getMyCommands result → commands (rows without a command or a description are dropped). */
export function commandsFromApi(result: unknown): BotMenuCommand[] {
  if (!Array.isArray(result)) return [];
  return result.flatMap((row: any): BotMenuCommand[] => {
    const command = String(row?.command ?? '').trim();
    const description = String(row?.description ?? '').trim();
    if (!command || !description) return [];
    return [row?.is_ephemeral === true ? { command, description, is_ephemeral: true } : { command, description }];
  });
}

/** getChatMenuButton result → button. */
export function buttonFromApi(result: any): BotMenuButton {
  if (result?.type === 'web_app') {
    return { type: 'web_app', text: String(result.text ?? ''), url: String(result.web_app?.url ?? '') };
  }
  return result?.type === 'commands' ? { type: 'commands' } : { type: 'default' };
}

const storedButton = (raw: any): BotMenuButton => (raw?.type === 'web_app'
  ? { type: 'web_app', text: String(raw.text ?? ''), url: String(raw.url ?? '') }
  : { type: raw?.type === 'commands' ? 'commands' : 'default' });

/** A stored snapshot, or null when the text is not one (older format, broken JSON). */
export function parseSnapshot(text: string | null | undefined): BotMenuSnapshot | null {
  if (!text) return null;
  try {
    const raw = JSON.parse(text);
    if (!raw || !Array.isArray(raw.lists) || !raw.button) return null;
    const lists = raw.lists.flatMap((list: any): BotMenuList[] => {
      const known = BOT_MENU_READS.some((key) => key.scope === list?.scope && key.language === list?.language);
      const commands = commandsFromApi(list?.commands);
      return known && commands.length ? [{ scope: list.scope, language: list.language, commands }] : [];
    });
    const snapshot: BotMenuSnapshot = { lists, button: storedButton(raw.button), readAt: Number(raw.readAt) || 0 };
    if (raw.lastSaved && Array.isArray(raw.lastSaved.commands)) {
      snapshot.lastSaved = {
        commands: commandsFromApi(raw.lastSaved.commands),
        button: storedButton(raw.lastSaved.button),
        at: Number(raw.lastSaved.at) || 0,
      };
    }
    if (raw.buttonWrite && Array.isArray(raw.buttonWrite.replaced)) {
      snapshot.buttonWrite = {
        button: storedButton(raw.buttonWrite.button),
        replaced: raw.buttonWrite.replaced.map(storedButton),
        at: Number(raw.buttonWrite.at) || 0,
      };
    }
    return snapshot;
  } catch {
    return null;
  }
}
