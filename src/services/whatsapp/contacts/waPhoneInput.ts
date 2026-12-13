/**
 * Typed phone number -> international digits for WhatsApp. Pure (used by the main process and the search box).
 * '0912 345 678' -> '84912345678' (Vietnamese national format), '+84 912 345 678' and '84912345678' stay, '0084...' loses its 00.
 */
export function normalizeWaDialInput(input: unknown): string {
  let digits = String(input ?? '').replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  else if (/^0\d{9}$/.test(digits)) digits = `84${digits.slice(1)}`;
  return digits;
}

/** Digits count a number needs before the search box offers "message this number". */
export const WA_MIN_DIAL_DIGITS = 8;

/** The text looks like a phone number (digits, spaces, + . - ( )) with enough digits. */
export function looksLikeWaPhone(input: unknown): boolean {
  const text = String(input ?? '').trim();
  if (!text || !/^\+?[\d\s.\-()]+$/.test(text)) return false;
  return normalizeWaDialInput(text).length >= WA_MIN_DIAL_DIGITS;
}

/** '84912345678' -> '+84 912 345 678' (grouped by 3 after the country code; shown in the search row). */
export function formatWaDial(digits: string): string {
  const d = String(digits || '');
  if (d.startsWith('84') && d.length >= 10) return `+84 ${d.slice(2).replace(/(\d{3})(?=\d)/g, '$1 ')}`;
  return `+${d}`;
}

/** wa.me/<number> or api.whatsapp.com/send?phone=<number>: the digits, or '' for any other link. */
export function parseWaMeLink(raw: string): string {
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`);
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    let phone = '';
    if (host === 'wa.me') phone = decodeURIComponent(url.pathname.split('/').filter(Boolean)[0] || '');
    else if (host === 'api.whatsapp.com' && url.pathname.startsWith('/send')) phone = url.searchParams.get('phone') || '';
    const digits = normalizeWaDialInput(phone);
    return digits.length >= WA_MIN_DIAL_DIGITS ? digits : '';
  } catch {
    return '';
  }
}
