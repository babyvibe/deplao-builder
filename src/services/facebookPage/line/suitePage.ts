/**
 * Reads the two pages of Facebook the channel loads over plain HTTP (never run in a browser):
 *  - the inbox page of Business Suite carries everything the live connection needs:
 *    GET https://business.facebook.com/latest/inbox/all?asset_id=<Page>. Ask with "accept: text/html": without it
 *    Facebook sends a shorter page and the version is missing;
 *  - the "Your Pages" page lists the Pages an admin manages: GET https://www.facebook.com/pages/?category=your_pages.
 */
import type { FbpManagedPage } from '../../../models/facebookPage';
import { CONTACTS, PAGE_MAILBOX, type LineConfig } from './PageLine';
import { parseJson } from './templates';

/** The JSON value that starts at `at`, whatever follows it. */
function valueAt(text: string, at: number): any {
  let depth = 0;
  let quoted = false;
  for (let i = at; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{' || c === '[') depth++;
    else if ((c === '}' || c === ']') && --depth === 0) return parseJson(text.slice(at, i + 1));
  }
  return null;
}

/** One settings block of the page: ["MqttWebConfig",[],{...},3790]. */
function block(html: string, name: string): any {
  const at = html.indexOf(`["${name}",[],{`);
  return at < 0 ? null : valueAt(html, html.indexOf('{', at));
}

/**
 * What each database is asked for, from the page's own settings. The page declares its Bloks version (Facebook's
 * ready-made layouts) for contacts only. The mailbox needs it too: without it a message sent through the official API
 * (text with buttons, gallery) arrives as "attachment unavailable".
 */
export function pageSyncParams(params: { mailbox?: string; contact?: string } | null | undefined): Record<string, string | undefined> {
  const { mailbox, contact } = params || {};
  const bloks = parseJson(contact || '{}')?.bloks_version;
  const box = mailbox ? parseJson(mailbox) : null;
  return { [PAGE_MAILBOX]: box ? JSON.stringify({ ...box, bloks_version: bloks }) : mailbox, [CONTACTS]: contact };
}

/** Everything the line needs except what Deplao keeps itself (device id, cursors, the Page's id). */
export type SuiteConfig = Omit<LineConfig, 'deviceId' | 'cursors' | 'pageId'>;

export type SuitePage =
  | { ok: true; config: SuiteConfig; uploadUrl: string; lsd: string }
  /**
   * signed_out: the session is gone. no_access: the account does not manage this Page (Facebook then sends a page of 74 KB
   * with the chat server in it, but no inbox settings and no version). page_changed: Facebook changed the page.
   */
  | { ok: false; reason: 'signed_out' | 'no_access' | 'page_changed' };

function signedInUser(html: string): any | null {
  const me = block(html, 'CurrentUserInitialData');
  return me && String(me.USER_ID ?? '0') !== '0' ? me : null;
}

export function readSuitePage(html: string): SuitePage {
  const me = signedInUser(html);
  if (!me) return { ok: false, reason: 'signed_out' };
  const mqtt = block(html, 'MqttWebConfig');
  const params = block(html, 'LSPlatformBizInboxSyncParams');
  // The page asks for the first chats itself: that request, kept inside the HTML, carries the version.
  const version = /version\\+":(\d{15,17})(?!\d)/.exec(html)?.[1] ?? /"LSVersion"[^)]*\)\{\w\.exports="(\d+)"/.exec(html)?.[1];
  if (!params && !version) return { ok: false, reason: 'no_access' };
  if (!mqtt?.endpoint || !version || !params) return { ok: false, reason: 'page_changed' };
  return {
    ok: true,
    config: {
      endpoint: String(mqtt.endpoint), accountId: String(me.ACCOUNT_ID ?? me.USER_ID), appId: String(me.APP_ID), version,
      capabilities: mqtt.capabilities, clientCapabilities: mqtt.clientCapabilities, chatOn: mqtt.chatVisibility,
      hostNameOverride: mqtt.hostNameOverride, syncParams: pageSyncParams(params),
    },
    uploadUrl: String(block(html, 'MercuryConfig')?.upload_url || ''), lsd: String(block(html, 'LSD')?.token || ''),
  };
}

/** The Page's own name and picture, as the inbox page shows them. A business portfolio may stand in one of the places. */
export function readPageCard(html: string, pageId: string): { name: string; picture: string } | null {
  if (!/^\d+$/.test(pageId)) return null;
  const text = String.raw`"((?:[^"\\]|\\.)*)"`;
  const places = [
    `"scope_id":"${pageId}","scope_name":${text}[^{}]*"scope_profile_picture":\\{"uri":${text}`,
    `"page_id":"${pageId}","page_name":${text},"page_profile_pic_uri":${text}`,
    `"page":\\{"name":${text},"id":"${pageId}"`,
  ];
  let name = '';
  let picture = '';
  for (const place of places) {
    const found = new RegExp(place).exec(html);
    name ||= String(parseJson(`"${found?.[1] ?? ''}"`) || '');
    picture ||= String(parseJson(`"${found?.[2] ?? ''}"`) || '');
  }
  return name ? { name, picture } : null;
}

export type ManagedPages = { ok: true; pages: FbpManagedPage[]; more: boolean } | { ok: false; reason: 'signed_out' | 'page_changed' };

/** The Pages of the "Your Pages" page: only what the server put in its data, never anything else with an id. */
export function readManagedPages(html: string): ManagedPages {
  if (!signedInUser(html)) return { ok: false, reason: 'signed_out' };
  const pages = new Map<string, FbpManagedPage>();
  let listed = false;
  let more = false;
  const add = (node: any, pageId: unknown): void => {
    const id = String(pageId ?? '');
    const name = String(node?.name ?? '').trim();
    if (!/^[1-9]\d{4,24}$/.test(id) || !name) return;
    const known = pages.get(id);
    pages.set(id, {
      pageId: id, profileId: String(node?.id || id), name,
      avatarUrl: String(node?.profile_picture?.uri || known?.avatarUrl || ''),
      unread: Number(node?.unseen_message_count) || known?.unread || 0,
    });
  };
  const walk = (value: any, depth: number): void => {
    if (!value || typeof value !== 'object' || depth > 80) return;
    if (!Array.isArray(value)) {
      const viewer = value.data?.viewer;
      const actor = viewer?.actor;
      const modern = actor?.additional_profiles_with_biz_tools;
      if (Array.isArray(modern?.edges)) {
        listed = true;
        more ||= modern.page_info?.has_next_page === true;
        for (const edge of modern.edges) add(edge?.node, edge?.node?.delegate_page_id);
      }
      // Profiles the admin can switch to: the same Pages, also when the list above is cut short.
      for (const row of Array.isArray(actor?.profile_switcher_eligible_profiles?.nodes) ? actor.profile_switcher_eligible_profiles.nodes : []) {
        if (row?.profile?.delegate_page_id) { listed = true; add(row.profile, row.profile.delegate_page_id); }
      }
      // Pages that were never moved to the new kind: their own id is the Page id.
      for (const key of ['admined_pages', 'adminedPages']) {
        if (!Array.isArray(viewer?.[key]?.nodes)) continue;
        listed = true;
        for (const node of viewer[key].nodes) add(node, node?.delegate_page_id || node?.id);
      }
    }
    for (const child of Object.values(value)) if (child && typeof child === 'object') walk(child, depth + 1);
  };
  for (const match of html.matchAll(/<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/g)) {
    // Most blocks hold nothing about Pages: skip the parse (the page is 1.6 MB).
    if (!/additional_profiles_with_biz_tools|profile_switcher_eligible_profiles|admined_?[pP]ages/.test(match[1])) continue;
    walk(parseJson(match[1]), 0);
  }
  return listed ? { ok: true, pages: [...pages.values()], more } : { ok: false, reason: 'page_changed' };
}
