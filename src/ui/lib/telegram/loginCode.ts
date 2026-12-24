/**
 * The code Telegram sends when a personal account signs in: 5 digits for some accounts, 6 for others.
 * Telegram tells the length together with "code sent" (`codeLength`, 0 = not told). It is shown to the
 * user and raises the limit of the field, but never makes the field refuse a code of 5 or 6 digits.
 */
const SHORTEST = 5;
const LONGEST = 6;

/** The digits in what was typed or pasted ("123 456", the whole message from Telegram), cut at the longest code. */
export function loginCodeDigits(text: string, codeLength = 0): string {
  return text.replace(/\D/g, '').slice(0, Math.max(LONGEST, codeLength));
}

/** Enough digits to try to sign in. */
export function isLoginCodeReady(code: string, codeLength = 0): boolean {
  return code.length >= Math.min(SHORTEST, codeLength || SHORTEST);
}
