/**
 * Which /commands the Telegram bot triggers of a workflow listen to. The engine (a customer's message arrives) and the bot
 * menu editor (does this command already have an answer?) read the trigger config through the same functions.
 */

/** "/Bang_Gia" → "bang_gia". */
export const bareCommand = (name: unknown): string => String(name ?? '').trim().replace(/^\//, '').toLowerCase();

/** "Khi user gửi lệnh cho Bot": the command and its aliases. Empty list = every command. */
export function botTriggerCommands(config: Record<string, any> | null | undefined): string[] {
  return [config?.command, ...String(config?.aliases ?? '').split(',')].map(bareCommand).filter(Boolean);
}

/** "Khi Bot nhận tin nhắn" keywords, lower case. */
export function botTriggerKeywords(config: Record<string, any> | null | undefined): string[] {
  return String(config?.keyword ?? '').split(',').map((item) => item.trim().toLowerCase()).filter(Boolean);
}

/**
 * Whether "Khi Bot nhận tin nhắn" takes /commands at all: they belong to "Khi user gửi lệnh cho Bot" (answering them in both
 * places gave customers two replies), unless the option is off or a keyword itself starts with "/".
 */
export function messageTriggerTakesCommands(config: Record<string, any> | null | undefined): boolean {
  return config?.ignoreCommands === false || botTriggerKeywords(config).some((item) => item.startsWith('/'));
}

/** Keyword filter of the message trigger; no keyword = every text. */
export function matchesBotKeywords(config: Record<string, any> | null | undefined, content: string): boolean {
  const keywords = botTriggerKeywords(config);
  if (!keywords.length) return true;
  const text = content.toLowerCase();
  switch (config?.keywordMode) {
    case 'contains_all': return keywords.every((item) => text.includes(item));
    case 'exact': return keywords.some((item) => text === item);
    case 'starts_with': return keywords.some((item) => text.startsWith(item));
    default: return keywords.some((item) => text.includes(item));
  }
}
