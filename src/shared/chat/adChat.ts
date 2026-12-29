/**
 * Conversations that began with an ad (pure, main + renderer): contacts.ad_ids holds the numbers of the ads, comma separated, the first ad first.
 * '' = it came from no ad. A customer who comes back through another ad has two numbers.
 */

/** Stands in for an ad whose number nobody told: the conversation is marked all the same. */
export const UNKNOWN_AD = '0';

const AD_NUMBER = /^\d{5,25}$/;

const listOf = (stored: unknown): string[] => String(stored ?? '').split(',').map((id) => id.trim()).filter(Boolean);

export const isAdChat = (contact: { ad_ids?: unknown } | null | undefined): boolean => listOf(contact?.ad_ids).length > 0;

/** The numbers somebody can look up in the ads manager. */
export const adIdsOf = (stored: unknown): string[] => listOf(stored).filter((id) => AD_NUMBER.test(id));

/** What is stored once more ads are known. The stand-in goes as soon as there is a number. */
export function addAdIds(stored: unknown, found: readonly string[]): string {
  const known = new Set(adIdsOf(stored));
  for (const id of found) if (AD_NUMBER.test(id)) known.add(id);
  if (known.size) return [...known].join(',');
  return listOf(stored).length || found.length ? UNKNOWN_AD : '';
}
