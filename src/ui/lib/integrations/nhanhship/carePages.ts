/**
 * Multi-page planning for Trung tâm Ship Nhanh → Chăm sóc tự động.
 *
 * One set of customer notices is the six texts + the master switch + the six "Tự gửi" switches, stored flat in
 * `page.notifyCustomer` (a `Record<string, string>`: group key = text, `_enabled` / `_auto:<group>` = '1' when on).
 * Several pages can share exactly the same set, so the screen edits one set and attaches it to one or more pages:
 * pages whose normalised set has the same signature form one group and are selected together when the tab opens.
 * A page with no custom text falls back to the default template, so "not customised" compares equal to "default text".
 *
 * Pure (no React / IPC).
 */
import type { NhanhShipPage } from '../../../../shared/integrations/nhanhship/types';
import {
  DEFAULT_SHIP_TEMPLATES,
  SHIP_TEMPLATE_GROUPS,
  shipNotifySwitches,
} from '../../../../shared/integrations/nhanhship/templates';

/** One normalised set of customer notices (the unit the screen edits and attaches to pages). */
export interface CareSet {
  /** One text per group of SHIP_TEMPLATE_GROUPS, always filled (default when the page has no custom text). */
  templates: Record<string, string>;
  /** Master "Bật chăm sóc tự động" switch. */
  master: boolean;
  /** One "Tự gửi" switch per group. */
  groups: Record<string, boolean>;
}

/** A page's set, read from its `notifyCustomer`; a missing key means the default text / switch off. */
export function careSetOf(page: NhanhShipPage | null | undefined): CareSet {
  const notify = page?.notifyCustomer || {};
  const templates: Record<string, string> = {};
  for (const group of SHIP_TEMPLATE_GROUPS) {
    const custom = notify[group];
    templates[group] = typeof custom === 'string' && custom.trim() ? custom : (DEFAULT_SHIP_TEMPLATES[group] ?? '');
  }
  const switches = shipNotifySwitches(notify);
  return { templates, master: switches.master, groups: switches.groups };
}

/** Stable signature of a set: same texts (trimmed) + same switches = the same set of notices. */
export function careSetSignature(set: CareSet): string {
  return JSON.stringify([
    SHIP_TEMPLATE_GROUPS.map((group) => String(set.templates[group] ?? '').trim()),
    !!set.master,
    SHIP_TEMPLATE_GROUPS.map((group) => !!set.groups[group]),
  ]);
}

/** Signature of one page's own set. */
export function carePageSignature(page: NhanhShipPage): string {
  return careSetSignature(careSetOf(page));
}

export interface CarePageGroup {
  signature: string;
  pages: NhanhShipPage[];
}

/** Pages grouped by set, groups and members kept in the order of `pages`. */
export function groupCarePages(pages: readonly NhanhShipPage[]): CarePageGroup[] {
  const groups: CarePageGroup[] = [];
  const bySignature = new Map<string, CarePageGroup>();
  for (const page of pages) {
    const signature = carePageSignature(page);
    const existing = bySignature.get(signature);
    if (existing) {
      existing.pages.push(page);
      continue;
    }
    const group: CarePageGroup = { signature, pages: [page] };
    bySignature.set(signature, group);
    groups.push(group);
  }
  return groups;
}

/** Page ids that share the anchor page's set (the group selected when the screen opens on that page). */
export function careGroupMembers(pages: readonly NhanhShipPage[], anchorPageId: string): string[] {
  const anchor = pages.find((page) => page.pageId === anchorPageId);
  if (!anchor) return [];
  const signature = carePageSignature(anchor);
  return pages.filter((page) => carePageSignature(page) === signature).map((page) => page.pageId);
}
