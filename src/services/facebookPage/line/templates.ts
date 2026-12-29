/**
 * Messages sent through the official API (text with buttons, gallery, quick replies), as a Business Suite session sees
 * them (docs/facebook-page/03-tin-shop-gui-qua-api.md).
 *
 * Text with buttons and galleries arrive as a ready-made layout ("Bloks") in column 127 of insertXmaAttachment: a tree
 * of boxes, texts and pictures, where a tappable box carries a small script of what the tap does. They come only when
 * the mailbox was asked for with the page's Bloks version (pageSyncParams). The other extras are in column 57 of the
 * message, as JSON.
 */
import type { FbpButton, FbpCardItem, FbpChoice, FbpPressed } from '../../../models/facebookPage';

/** Outside links are wrapped as l.facebook.com/l.php?u=<the real one>. */
export function realLink(link: unknown): string {
  const raw = String(link ?? '');
  if (!raw) return '';
  try {
    const url = new URL(raw);
    return /(^|\.)facebook\.com$/.test(url.hostname) && url.pathname === '/l.php' ? url.searchParams.get('u') || raw : raw;
  } catch {
    return '';
  }
}

export function parseJson<T = any>(text: unknown): T | null {
  try { return JSON.parse(String(text)) as T; } catch { return null; }
}

const OPENS_LINK = /OpenUrlV2, "((?:[^"\\]|\\.)*)"/;

/** A tap opens a link, dials a number, or sends the button's title back to the Page. */
function tapOf(script: string): Omit<FbpButton, 'title'> {
  const link = OPENS_LINK.exec(script);
  if (link) {
    const url = realLink(parseJson<string>(`"${link[1]}"`) ?? '');
    return { type: url.startsWith('tel:') ? 'phone_number' : 'web_url', ...(url ? { url } : {}) };
  }
  return { type: script.includes('SendTextMessageCTA') ? 'postback' : 'other' };
}

interface Content { texts: string[]; images: string[]; url?: string; buttons: FbpButton[] }

/** A tappable box around one text is a button; around anything more it is the card itself. */
function contentOf(node: any): Content {
  const found: Content = { texts: [], images: [], url: undefined, buttons: [] };
  if (node === null || typeof node !== 'object') return found;
  for (const [name, part] of Object.entries<any>(node)) {
    if (name === 'bk.components.Text') { if (part?.text) found.texts.push(String(part.text)); continue; }
    if (name === 'bk.components.Image') { if (part?.url) found.images.push(String(part.url)); continue; }
    const inside = contentOf(part);
    const tap = typeof part?.on_click === 'string' ? tapOf(part.on_click) : null;
    if (tap && inside.texts.length === 1 && !inside.images.length && !inside.buttons.length) {
      found.buttons.push({ title: inside.texts[0], ...tap });
      continue;
    }
    found.texts.push(...inside.texts);
    found.images.push(...inside.images);
    found.buttons.push(...inside.buttons);
    found.url ??= inside.url ?? tap?.url;
  }
  return found;
}

/** What a ready-made layout says: { text, buttons } for text with buttons, { items } for cards. Null when there is none. */
export function readLayout(encoded: unknown): { text?: string; buttons?: FbpButton[]; items?: FbpCardItem[] } | null {
  const content = parseJson(encoded)?.content;
  const cells = (Array.isArray(content?.list) ? content.list : [content])
    .map((c: any) => c?.custom_template_data)
    .filter((c: any) => typeof c?.payload === 'string');
  if (!cells.length) return null;
  const read = cells.map((cell: any) => ({
    kind: String(cell.type ?? ''),
    ...contentOf(parseJson(cell.payload)?.layout?.bloks_payload?.tree),
  }));
  if (read.length === 1 && read[0].kind.endsWith('_button')) return { text: read[0].texts.join('\n'), buttons: read[0].buttons };
  return {
    items: read.map(({ texts: [title, ...rest], images, url, buttons }: Content & { kind: string }) => ({
      title, subtitle: rest.join('\n') || undefined, image: images[0], url, buttons,
    })),
  };
}

/** Which app sent a message, the quick replies it offered, and the button or quick reply a customer pressed. */
export function readExtras(encoded: unknown): { appId?: string; choices?: FbpChoice[]; pressed?: FbpPressed } {
  const raw = String(encoded ?? '');
  const extras: any = (raw && parseJson(raw)) || {};
  const quick = extras.quick_replies;
  const button = parseJson(extras.postback_data ?? 'null');
  const appId = /"api_app_id":"?(\d+)/.exec(raw)?.[1]; // read as text: an id may be too long for a number
  const out: { appId?: string; choices?: FbpChoice[]; pressed?: FbpPressed } = {};
  if (appId) out.appId = appId;
  if (Array.isArray(quick) && quick.length) {
    out.choices = quick.map((q: any) => ({
      title: String(q?.title ?? ''), type: q?.content_type ? String(q.content_type) : undefined, image: q?.image_url || undefined,
    }));
  }
  // The shop's own payload comes with a quick reply; for a button only the message it belongs to.
  if (button) out.pressed = { type: 'button', ...(button.prev_message_id ? { messageId: String(button.prev_message_id) } : {}) };
  else if (quick && !Array.isArray(quick)) out.pressed = { type: 'quick_reply', ...(quick.payload != null ? { payload: String(quick.payload) } : {}) };
  return out;
}
