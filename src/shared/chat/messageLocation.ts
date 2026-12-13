/**
 * Location a customer sent in chat, read from a stored `messages` row: a Zalo / Telegram / WhatsApp location pin, or a
 * map link or coordinates inside a text message. Pure (no DB, no network): the Ship Nhanh adapter scans recent rows with
 * it to fill the receiver location of a same-day (hoả tốc) order.
 */
import { pointOf, readMapsText, type GeoPoint } from '../maps/googleMapsLink';

/** msg_type of location pins: Zalo, Telegram (pin / venue), WhatsApp. */
export const LOCATION_MSG_TYPES = ['chat.location.new', 'telegram.location', 'telegram.venue', 'location'] as const;

export interface MessageLocationRow {
  msg_type?: string | null;
  content?: string | null;
  attachments?: string | null;
}

export type MessageLocation =
  | {
    kind: 'point';
    point: GeoPoint;
    via: 'pin' | 'link' | 'coordinates';
    label?: string;
    live?: boolean;
    /** Only the map center of a link (no pin). */
    approximate?: boolean;
  }
  /** A short map link (maps.app.goo.gl…): the coordinates come after following it. */
  | { kind: 'link'; url: string; label?: string };

function parseJson(text: unknown): any {
  if (typeof text !== 'string' || !text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function cleanLabel(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  return text ? text.slice(0, 200) : undefined;
}

function attachmentList(attachments: unknown): any[] {
  const parsed = parseJson(attachments);
  if (Array.isArray(parsed)) return parsed;
  return parsed && typeof parsed === 'object' ? [parsed] : [];
}

/** Zalo chat.location.new: content `{ description, params }`, params a JSON string or object with string coordinates. */
function zaloPin(content: string | null | undefined): MessageLocation | null {
  const parsed = parseJson(content);
  if (!parsed || typeof parsed !== 'object') return null;
  const params = typeof parsed.params === 'string' ? parseJson(parsed.params) : parsed.params;
  const point = pointOf(params?.latitude, params?.longitude);
  return point ? { kind: 'point', point, via: 'pin', label: cleanLabel(parsed.description || parsed.title) } : null;
}

/** Telegram: attachments `[{ type: 'location' | 'venue', latitude, longitude, title, address, live }]`. */
function telegramPin(attachments: string | null | undefined): MessageLocation | null {
  for (const item of attachmentList(attachments)) {
    if (item?.type !== 'location' && item?.type !== 'venue') continue;
    const point = pointOf(item.latitude, item.longitude);
    if (point) {
      return { kind: 'point', point, via: 'pin', label: cleanLabel(item.title || item.address), live: !!item.live };
    }
  }
  return null;
}

/** WhatsApp: the `{ type: 'wa', location: { latitude, longitude, name, address } }` item of attachments. */
function whatsappPin(attachments: string | null | undefined): MessageLocation | null {
  for (const item of attachmentList(attachments)) {
    const location = item?.location;
    const point = location ? pointOf(location.latitude, location.longitude) : null;
    if (point) return { kind: 'point', point, via: 'pin', label: cleanLabel(location.name || location.address) };
  }
  return null;
}

export function locationOfMessage(row: MessageLocationRow | null | undefined): MessageLocation | null {
  if (!row) return null;
  const type = String(row.msg_type || '');
  if (type === 'chat.location.new') return zaloPin(row.content);
  if (type === 'telegram.location' || type === 'telegram.venue') return telegramPin(row.attachments);
  if (type === 'location') return whatsappPin(row.attachments);

  // Text, caption or link preview (Zalo keeps a shared link inside JSON content).
  const fromContent = readMapsText(String(row.content || ''), { loose: true });
  if (fromContent.kind === 'point') {
    return {
      kind: 'point',
      point: fromContent.point,
      via: fromContent.via,
      label: fromContent.name,
      ...(fromContent.approximate ? { approximate: true } : {}),
    };
  }
  if (fromContent.kind === 'link') return { kind: 'link', url: fromContent.url, label: fromContent.name };
  // Attachments only for links (a link preview): their number arrays (waveforms, sizes) are not coordinates.
  const fromAttachments = readMapsText(String(row.attachments || ''), { coordinates: false });
  if (fromAttachments.kind === 'point') {
    return {
      kind: 'point',
      point: fromAttachments.point,
      via: 'link',
      label: fromAttachments.name,
      ...(fromAttachments.approximate ? { approximate: true } : {}),
    };
  }
  if (fromAttachments.kind === 'link') return { kind: 'link', url: fromAttachments.url, label: fromAttachments.name };
  return null;
}
