/**
 * Pickup warehouses of Ship Nhanh: which ones the app lists and offers.
 *
 * The Open API can only list and add warehouses (no edit, no stop). The app edits a warehouse the way ship.nhanh.vn
 * does, by adding a new one and moving the pages onto it, but it cannot stop the old one: that one stays active on
 * Nhanh, and the app hides it.
 * - Replaced on purpose: the shop machine keeps `{ oldId: newId }` with the Ship Nhanh settings.
 * - An older copy with the same pickup data (name, phone, street, area ids) as another listed warehouse: what adding a
 *   map location left before the app kept that record, or a double add.
 * A replaced warehouse still resolves by id (old orders) and stays listed while a page still picks up there.
 * Pure (shared by the adapter and the renderer).
 */
import { warehousePoint } from './instant';
import type { SenderAddress } from './types';

/** Old warehouse id → the warehouse that replaced it. */
export type ReplacedWarehouses = Record<string, number>;

const AREA_KEYS = ['cityIdV1', 'districtIdV1', 'wardIdV1', 'provinceId', 'wardId'] as const;

function textKey(value: unknown): string {
  return String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Same pickup place and contact, the map location and the default flag aside. Empty when name or street is missing. */
export function warehouseDataKey(item: Partial<SenderAddress> | null | undefined): string {
  if (!item) return '';
  const name = textKey(item.name);
  const street = textKey(item.address);
  if (!name || !street) return '';
  const mobile = String(item.mobile ?? '').replace(/\D/g, '');
  const areas = AREA_KEYS.map((key) => Number(item[key]) || 0).join('-');
  return [name, mobile, street, areas].join('|');
}

/** Valid `{ oldId: newId }` pairs only (positive ids, never a warehouse replacing itself). */
export function cleanReplacedWarehouses(raw: unknown): ReplacedWarehouses {
  const out: ReplacedWarehouses = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const oldId = Number(key);
    const newId = Number(value);
    if (!Number.isInteger(oldId) || !Number.isInteger(newId) || oldId <= 0 || newId <= 0 || oldId === newId) continue;
    out[String(oldId)] = newId;
  }
  return out;
}

/** The copy to keep: the one the shop made on purpose, then one with a map location, the default one, the newest. */
function betterCopy(a: SenderAddress, b: SenderAddress, madeOnPurpose: ReadonlySet<number>): SenderAddress {
  const ra = madeOnPurpose.has(Number(a.id)) ? 1 : 0;
  const rb = madeOnPurpose.has(Number(b.id)) ? 1 : 0;
  if (ra !== rb) return ra > rb ? a : b;
  const pa = warehousePoint(a) ? 1 : 0;
  const pb = warehousePoint(b) ? 1 : 0;
  if (pa !== pb) return pa > pb ? a : b;
  const da = Number(a.isDefault) ? 1 : 0;
  const db = Number(b.isDefault) ? 1 : 0;
  if (da !== db) return da > db ? a : b;
  return Number(b.id) > Number(a.id) ? b : a;
}

/**
 * Sets `replacedBy` on the warehouses another listed warehouse replaced (the shop's record first, then older copies)
 * and clears it on the rest. A chain ends on a warehouse that is not replaced; a record whose new warehouse is not
 * listed (stopped on ship.nhanh.vn) hides nothing.
 */
export function markReplacedWarehouses(
  items: readonly SenderAddress[],
  replaced: ReplacedWarehouses | null | undefined,
): SenderAddress[] {
  const listed = new Set(items.map((item) => Number(item.id)));
  /** One way out per warehouse: the record of an edit, else the copy it duplicates. */
  const next = new Map<number, number>();
  const madeOnPurpose = new Set<number>();

  for (const [oldKey, newId] of Object.entries(cleanReplacedWarehouses(replaced))) {
    const oldId = Number(oldKey);
    if (!listed.has(oldId) || !listed.has(newId)) continue;
    next.set(oldId, newId);
    madeOnPurpose.add(newId);
  }

  // Copies of the same warehouse point at one of them. All copies take part, also an edited one: its older copies
  // then follow its record to the warehouse that replaced it.
  const keepers = new Map<string, SenderAddress>();
  for (const item of items) {
    const key = warehouseDataKey(item);
    if (!key) continue;
    const current = keepers.get(key);
    keepers.set(key, current ? betterCopy(current, item, madeOnPurpose) : item);
  }
  const reaches = (from: number, to: number): boolean => {
    const seen = new Set<number>();
    for (let at: number | undefined = from; at !== undefined; at = next.get(at)) {
      if (at === to) return true;
      if (seen.has(at)) return false;
      seen.add(at);
    }
    return false;
  };
  for (const item of items) {
    const id = Number(item.id);
    if (next.has(id)) continue;
    const key = warehouseDataKey(item);
    const keeper = key ? keepers.get(key) : undefined;
    if (!keeper || Number(keeper.id) === id) continue;
    // An edit that went back to this copy's data (say, only the location removed) leads from the keeper to this
    // one: this copy is the current warehouse then.
    if (reaches(Number(keeper.id), id)) continue;
    next.set(id, Number(keeper.id));
  }

  const finalTarget = (id: number): number | null => {
    const seen = new Set<number>([id]);
    let target = next.get(id);
    while (target !== undefined && next.has(target)) {
      if (seen.has(target)) return null;
      seen.add(target);
      target = next.get(target);
    }
    return target ?? null;
  };

  return items.map((item) => {
    const { replacedBy: _previous, ...rest } = item;
    const target = finalTarget(Number(item.id));
    return (target ? { ...rest, replacedBy: target } : rest) as SenderAddress;
  });
}

function usedWarehouseIds(pages: readonly { defaultSenderAddressId?: number | null }[] | null | undefined): Set<number> {
  const used = new Set<number>();
  for (const page of pages || []) {
    const id = Number(page.defaultSenderAddressId);
    if (id > 0) used.add(id);
  }
  return used;
}

/** Warehouses to list and offer: not replaced, or replaced while a page still picks up there. */
export function visibleWarehouses(
  items: readonly SenderAddress[],
  pages: readonly { defaultSenderAddressId?: number | null }[] | null | undefined,
): SenderAddress[] {
  const used = usedWarehouseIds(pages);
  return items.filter((item) => !item.replacedBy || used.has(Number(item.id)));
}

/** Replaced warehouses no page uses any more (hidden by the app, still active on Nhanh). */
export function hiddenWarehouses(
  items: readonly SenderAddress[],
  pages: readonly { defaultSenderAddressId?: number | null }[] | null | undefined,
): SenderAddress[] {
  const used = usedWarehouseIds(pages);
  return items.filter((item) => !!item.replacedBy && !used.has(Number(item.id)));
}
