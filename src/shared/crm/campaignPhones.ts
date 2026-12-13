/**
 * Phone numbers typed or pasted into CRM (campaign recipients "Theo SĐT", "Thêm vào Liên hệ CRM").
 *
 * Zalo keeps the Vietnamese local form (0901234567, +84 / 84 → 0). WhatsApp is international: the digits with the country code
 * (84901234567) are what the account is looked up with and what `contacts.phone` stores, so a number is never rewritten to a
 * Vietnamese local form there (that would turn 84901234567 into a number that no WhatsApp account has).
 * Pure: no DB, no React. Test: src/__tests__/crm/campaignPhones.test.ts.
 */

/** Digits of an international number: spaces, dashes, dots, brackets, a leading "+" and a "00" call prefix removed. */
export function waPhoneDigits(raw: unknown): string {
  let s = String(raw ?? '').replace(/[\s\-().]/g, '');
  if (s.startsWith('+')) s = s.slice(1);
  else if (s.startsWith('00')) s = s.slice(2);
  return /^\d+$/.test(s) ? s : '';
}

/** Zalo / other channels: remove spaces and dashes, +84 / 84 prefix → 0. */
export function localPhone(raw: string): string {
  let s = String(raw ?? '').replace(/[\s\-().]/g, '');
  if (s.startsWith('+84')) s = '0' + s.slice(3);
  else if (s.startsWith('84') && s.length >= 11) s = '0' + s.slice(2);
  return s;
}

/** The form a number is kept in for this channel (the key of the recipient list and of the match against CRM contacts). */
export function normalizeCampaignPhone(raw: unknown, channel?: string | null): string {
  return channel === 'whatsapp' ? waPhoneDigits(raw) : localPhone(String(raw ?? ''));
}

/** Plausible number for this channel: WhatsApp 8-15 digits with the country code (E.164), others 9-12 digits. */
export function isValidCampaignPhone(phone: string, channel?: string | null): boolean {
  return channel === 'whatsapp' ? /^[1-9]\d{7,14}$/.test(phone) : /^\d{9,12}$/.test(phone);
}

/** Display form: WhatsApp "+84901234567"; other channels are shown by the caller's own formatter. */
export function displayCampaignPhone(phone: string, channel?: string | null): string {
  return channel === 'whatsapp' && /^\d+$/.test(phone) ? `+${phone}` : phone;
}

/** One row of the bridge's isOnWhatsApp answer. */
export interface WhatsAppNumberCheck {
  query?: string;
  phone?: string;
  jid?: string;
  lid?: string;
  isIn?: boolean;
  verifiedName?: string;
}

export interface WhatsAppNumberSplit {
  /** Numbers that have WhatsApp, by digits. */
  onWhatsApp: Map<string, WhatsAppNumberCheck>;
  /** Numbers the lookup answered "no" for. A number missing from the answer is NOT here: it is unknown, not refused. */
  missing: string[];
}

/** Splits the numbers that were checked by what the lookup answered. */
export function splitWhatsAppChecks(phones: readonly string[], results: readonly WhatsAppNumberCheck[]): WhatsAppNumberSplit {
  const byDigits = new Map<string, WhatsAppNumberCheck>();
  for (const row of results || []) {
    const key = waPhoneDigits(row?.query || row?.phone);
    if (key) byDigits.set(key, row);
  }
  const onWhatsApp = new Map<string, WhatsAppNumberCheck>();
  const missing: string[] = [];
  for (const phone of phones) {
    const row = byDigits.get(phone);
    if (!row) continue;
    if (row.isIn) onWhatsApp.set(phone, row);
    else missing.push(phone);
  }
  return { onWhatsApp, missing };
}

/** Lookup batches (the bridge call takes at most 100 numbers). */
export const WHATSAPP_CHECK_BATCH = 100;
