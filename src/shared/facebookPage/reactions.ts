/** The reactions of Facebook posts and comments, in Facebook's own order (pure, main + renderer). */
const REACTIONS: ReadonlyArray<{ emoji: string; id: string; customersOnly?: boolean }> = [
  { emoji: '👍', id: '1635855486666999' },
  { emoji: '❤️', id: '1678524932434102' },
  { emoji: '🤗', id: '613557422527858', customersOnly: true }, // Care: not offered to a Page
  { emoji: '😆', id: '115940658764963' },
  { emoji: '😮', id: '478547315650144' },
  { emoji: '😢', id: '908563459236466' },
  { emoji: '😡', id: '444813342392137' },
];

/** What a Page can answer a comment with. */
export const FBP_COMMENT_REACTIONS: readonly string[] = REACTIONS.filter((r) => !r.customersOnly).map((r) => r.emoji);

const plain = (emoji: unknown): string => String(emoji ?? '').replace(/\uFE0F/g, '');

/** Facebook's number of a reaction; '' when a Page cannot give it. */
export const fbpReactionId = (emoji: unknown): string => REACTIONS.find((r) => !r.customersOnly && plain(r.emoji) === plain(emoji))?.id ?? '';

/** A kind Facebook adds one day still counts, as a like. */
export const fbpReactionEmoji = (id: unknown): string => (id ? REACTIONS.find((r) => r.id === String(id))?.emoji ?? '👍' : '');
