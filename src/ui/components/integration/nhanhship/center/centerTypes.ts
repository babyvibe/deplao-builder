/**
 * Shared shapes of the Ship Nhanh center (popup and full page): section ids, the context handed to every section and
 * the section table entry. Kept in its own file so a section never imports the frame that renders it.
 */
import type { ComponentType } from 'react';

/** Sections of ship.nhanh.vn, adjusted for Deplao. Only the ones in SHIP_CENTER_SECTIONS are shown. */
export type ShipCenterSectionId = 'overview' | 'orders' | 'create' | 'rate' | 'tickets' | 'warehouse' | 'care' | 'settings';

export interface ShipCenterSectionParams {
  appOrderId?: string;
  orderCode?: string;
  /** Page to select when the section is "Chăm sóc tự động" (set by the "Báo khách" button of a page row). */
  focusPageId?: string;
  /** Initial filter of the tickets / orders list; `'attention'` = Cần xử lý. */
  group?: string;
}

/** Everything a section may read; the frame owns the page filter and the current section. */
export interface ShipCenterContext {
  mode: 'popup' | 'page';
  /** '' = every page attached to Ship Nhanh. */
  pageId: string;
  appOrderId?: string;
  orderCode?: string;
  focusPageId?: string;
  /** Initial list filter handed to the section; `'attention'` = Cần xử lý. */
  group?: string;
  /** Page / conversation the center was opened for (chat card "Chi tiết"), when known. */
  accountId?: string;
  threadId?: string;
  /** Sections that exist in this build (the later stages add Create / Rate / Tickets / Settings). */
  availableSections: readonly ShipCenterSectionId[];
  openSection: (id: ShipCenterSectionId, params?: ShipCenterSectionParams) => void;
}

export interface ShipCenterSectionProps {
  ctx: ShipCenterContext;
}

export interface ShipCenterSectionDef {
  id: ShipCenterSectionId;
  label: string;
  /** Tab bar icon. */
  icon: ComponentType<{ className?: string }>;
  /** Tab bar group: daily work, then setup. */
  group: 'work' | 'setup';
  /** The section fills the body height and scrolls its own list (Vận đơn). */
  fill?: boolean;
  Component: ComponentType<ShipCenterSectionProps>;
}

/** Internal: close the popup before opening a conversation from inside the center. */
export const SHIP_CENTER_CLOSE_EVENT = 'nhanhship:centerClose';
