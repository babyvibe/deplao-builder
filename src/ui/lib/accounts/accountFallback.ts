/**
 * Picture-less account avatar: what to show instead of the picture.
 *
 * An account named after its phone number or id ("+84901234567", "0912 345 678", "1000123…", a WhatsApp or Instagram
 * account with no profile name) has a first character that says nothing, so it gets a person silhouette instead of a
 * "+" or a digit. Every other name keeps its first letter (or, in the narrow rail, the channel glyph).
 */

/** Name starts with "+" or a digit: a phone number or an id, not a person's name. */
export function usesPersonSilhouette(name: string | null | undefined): boolean {
  return /^[+0-9]/.test(String(name ?? '').trim());
}

/** First character of a name, uppercase, for the letter avatar. `?` when there is nothing to show. */
export function accountInitial(name: string | null | undefined): string {
  const first = Array.from(String(name ?? '').trim())[0];
  return first ? first.toUpperCase() : '?';
}
