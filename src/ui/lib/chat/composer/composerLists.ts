/**
 * Lists that open from the text box while typing: quick messages ("/") and @ mentions. The row lit on the screen is the one that
 * Enter takes, and taking a quick message with pictures sends it at once: the order and the keys are decided here, in one place.
 * Tested in src/__tests__/chat/composer/composerLists.test.ts.
 */

interface QuickMessageRow {
  keyword: string;
  message: { title: string };
}

/**
 * Quick messages for the letters typed, best match first: the keyword itself, keywords that start with the letters, keywords that
 * contain them, texts that contain them. Within a group the order stays as it was.
 */
export function matchQuickMessages<T extends QuickMessageRow>(items: readonly T[], typed: string): T[] {
  const letters = typed.trim().toLowerCase();
  if (!letters) return [...items];
  const groups: T[][] = [[], [], [], []];
  for (const item of items) {
    const keyword = (item.keyword || '').toLowerCase();
    if (keyword === letters) groups[0].push(item);
    else if (keyword.startsWith(letters)) groups[1].push(item);
    else if (keyword.includes(letters)) groups[2].push(item);
    else if ((item.message?.title || '').toLowerCase().includes(letters)) groups[3].push(item);
  }
  return groups.flat();
}

/**
 * What a key does while such a list shows. 'stay' = the key is used up and nothing changes: a held key takes nothing, and Tab never goes
 * on to open the next conversation (what it does without a list). null = the key does what it does without the list: Enter sends the
 * box when nothing matches; while a word is being composed (IME) the key belongs to the input method.
 */
export function listKeyAction(
  event: { key: string; repeat?: boolean }, list: { count: number; composing: boolean },
): 'next' | 'previous' | 'take' | 'close' | 'stay' | null {
  const { key, repeat } = event;
  if (key === 'Escape') return 'close';
  if (key === 'Tab') return list.count && !list.composing && !repeat ? 'take' : 'stay';
  if (!list.count || list.composing) return null;
  if (key === 'ArrowDown') return 'next';
  if (key === 'ArrowUp') return 'previous';
  if (key === 'Enter') return repeat ? 'stay' : 'take';
  return null;
}
