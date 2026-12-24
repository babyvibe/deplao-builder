/**
 * "/" suggestions of the composer in a chat with a bot, matched like Telegram: the typed letters must start the command
 * ("/st" never offers /restart). Tested in src/__tests__/telegram/botCommands.test.ts.
 */

/** The command being typed ("/Ba" → "ba"); null = the text is something else, or a whole command with words after it. */
export function typedBotCommand(text: string): string | null {
  const match = /^\/(\S*)$/.exec(text);
  return match ? match[1].replace(/@\w*$/, '').toLowerCase() : null;
}

/** Commands to offer for this text: all of them when nothing is being typed (the menu was opened by its button), the typed one first. */
export function suggestBotCommands<T extends { command: string }>(commands: readonly T[], text: string): T[] {
  const typed = typedBotCommand(text);
  if (typed === null) return text.startsWith('/') ? [] : [...commands];
  const matches = commands.filter((item) => item.command.toLowerCase().startsWith(typed));
  return [
    ...matches.filter((item) => item.command.toLowerCase() === typed),
    ...matches.filter((item) => item.command.toLowerCase() !== typed),
  ];
}

/**
 * What Enter and Tab do while the list shows, as in Telegram Desktop: Enter sends the highlighted command at once, Tab puts it in the
 * box so that words can follow it. 'stay' = the key is used up and nothing changes: Tab never replaces another text or a message being
 * edited, and never goes on to open the next conversation (what it does without the list). null = the key does what it does without
 * the list: Enter sends a command typed in full exactly as it was typed. No picked command = the list is still being read, or empty.
 */
export function botCommandKeyAction(
  key: string, picked: string | undefined, box: { text: string; editing?: boolean },
): 'send' | 'fill' | 'stay' | null {
  const typed = box.editing ? null : typedBotCommand(box.text);
  if (key === 'Enter') return !picked || picked.toLowerCase() === typed ? null : 'send';
  if (key === 'Tab') return picked && !box.editing && (typed !== null || !box.text.trim()) ? 'fill' : 'stay';
  return null;
}
