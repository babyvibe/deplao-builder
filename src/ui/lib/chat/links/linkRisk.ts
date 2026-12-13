/**
 * Warning signs of a link a message asks to open with a button (WhatsApp business messages): the real page hidden behind
 * a short link, an IP number, look-alike letters, no encryption, or not a web page at all; a sender nobody saved; a text
 * that baits for a login. Pure helpers: the warning dialog (components/chat/whatsapp/WaLinkWarning) decides how loud to be.
 */

export type LinkRiskReason = 'shortener' | 'ip' | 'punycode' | 'http' | 'notWeb';

export interface LinkInfo {
  /** Host to show (without "www."), '' when the address cannot be read */
  host: string;
  /** The address as given */
  url: string;
  reasons: LinkRiskReason[];
}

/** Link shorteners: the page behind them is unknown until it opens. */
const SHORTENERS = new Set([
  'bit.ly', 'tinyurl.com', 't.co', 'goo.gl', 'is.gd', 'cutt.ly', 'rb.gy', 'shorturl.at', 'ow.ly', 's.id', 'tiny.cc',
  'rebrand.ly', 'bit.do', 'v.gd', 't.ly', 'buff.ly', 'shorte.st', 'adf.ly', 'short.io', 'tiny.one', 'qrco.de',
]);

export function describeLink(raw: string): LinkInfo {
  const url = String(raw || '').trim();
  let parsed: URL | null = null;
  try {
    parsed = new URL(url);
  } catch {
    parsed = null;
  }
  if (!parsed) return { host: '', url, reasons: ['notWeb'] };
  const reasons: LinkRiskReason[] = [];
  const scheme = parsed.protocol.toLowerCase();
  if (scheme !== 'https:' && scheme !== 'http:') reasons.push('notWeb');
  else if (scheme === 'http:') reasons.push('http');
  // URL() already turns look-alike Unicode host names into punycode (xn--)
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith('[')) reasons.push('ip');
  if (host.split('.').some((label) => label.startsWith('xn--'))) reasons.push('punycode');
  if (SHORTENERS.has(host)) reasons.push('shortener');
  return { host, url, reasons };
}

/** A chat name that is only a phone number: nobody saved the sender and no verified name came with the messages. */
export function isPhoneOnlyName(name: unknown): boolean {
  const s = String(name ?? '').trim();
  return !s || /^\+?[\d\s().-]{5,}$/.test(s);
}

/** Words of "verify your account / you won" bait, compared without accents. */
const BAIT = /\b(xac minh|xac thuc|dang nhap|khoa tai khoan|tam khoa|bi khoa|mat khau|otp|verify|verification|suspend(ed)?|locked|log ?in|password|trung thuong|nhan thuong)\b/;

/** The message text asks to verify, log in, unlock or claim a prize: the usual bait of a fake page. */
export function looksLikeAccountBait(text: unknown): boolean {
  const plain = String(text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
  return BAIT.test(plain);
}
