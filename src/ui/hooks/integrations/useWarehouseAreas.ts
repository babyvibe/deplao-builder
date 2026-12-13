/**
 * Area names of Ship Nhanh pickup warehouses. senderaddress/list only sends the area ids, so the names come from the
 * address catalog: the old 3 levels (ward, district, province: the address shops know) and, when asked, the current
 * 2 levels (ward, province). Each list is loaded once and cached (store / oldAreaCatalog).
 */
import { useEffect, useMemo, useState } from 'react';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import { loadV1Provinces, loadV1Wards } from '@/lib/integrations/nhanhship/oldAreaCatalog';
import type { LocationItem, SenderAddress } from '../../../shared/integrations/nhanhship/types';

export interface WarehouseAreaNames {
  /** Ward, district, province of the old 3-level address (the names found so far). */
  v1: string[];
  /** Ward, province of the current 2-level address; empty unless asked for. */
  v2: string[];
}

function nameOf(items: readonly LocationItem[], id: unknown): string {
  const wanted = Number(id);
  if (!(wanted > 0)) return '';
  return String(items.find((item) => Number(item.id) === wanted)?.name ?? '').trim();
}

async function v1Names(address: SenderAddress): Promise<string[]> {
  const provinceId = Number(address.cityIdV1) || 0;
  const districtId = Number(address.districtIdV1) || 0;
  if (!provinceId) return [];
  const provinces = await loadV1Provinces();
  const districts = districtId ? await useNhanhShipStore.getState().loadDistricts(provinceId) : [];
  const wards = districtId ? await loadV1Wards(districtId) : [];
  return [nameOf(wards, address.wardIdV1), nameOf(districts, districtId), nameOf(provinces, provinceId)].filter(Boolean);
}

async function v2Names(address: SenderAddress): Promise<string[]> {
  const provinceId = Number(address.provinceId) || 0;
  if (!provinceId) return [];
  const store = useNhanhShipStore.getState();
  const provinces = await store.loadProvinces();
  const wards = await store.loadWards(provinceId);
  return [nameOf(wards, address.wardId), nameOf(provinces, provinceId)].filter(Boolean);
}

/** Names by warehouse id; a warehouse is missing until its names are loaded (or when the catalog is unreachable). */
export function useWarehouseAreas(
  addresses: readonly SenderAddress[],
  opts: { v2?: boolean } = {},
): Map<number, WarehouseAreaNames> {
  const withV2 = !!opts.v2;
  const [names, setNames] = useState<Map<number, WarehouseAreaNames>>(() => new Map());

  // Re-run only when an id or an area id changes, not on every new array of the same warehouses.
  const signature = useMemo(() => addresses
    .map((item) => [item.id, item.cityIdV1, item.districtIdV1, item.wardIdV1, withV2 ? item.provinceId : 0, withV2 ? item.wardId : 0].join(':'))
    .join('|'), [addresses, withV2]);

  useEffect(() => {
    let alive = true;
    const list = [...addresses];
    (async () => {
      // One warehouse after another: they mostly share a province, whose lists are then cached.
      for (const address of list) {
        try {
          const v1 = await v1Names(address);
          const v2 = withV2 ? await v2Names(address) : [];
          if (!alive) return;
          setNames((current) => {
            const next = new Map(current);
            next.set(Number(address.id), { v1, v2 });
            return next;
          });
        } catch {
          // The catalog is unreachable: the street line alone is shown.
        }
      }
    })();
    return () => { alive = false; };
    // `addresses` is read through `signature`
  }, [signature]);

  return names;
}

/** "12 Lê Lợi, Phường Dịch Vọng, Quận Cầu Giấy, Hà Nội": street, then the area names that are known. */
export function warehouseAddressLine(address: Pick<SenderAddress, 'address'>, areas?: readonly string[] | null): string {
  return [String(address.address ?? '').trim(), ...(areas || [])].filter(Boolean).join(', ');
}
