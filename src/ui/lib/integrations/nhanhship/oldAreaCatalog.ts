/**
 * The old 3-level address catalog of Ship Nhanh (`locationVersion` v1: province → district → ward), which warehouses
 * use. Cached here for the whole renderer; the store only keeps the current 2-level catalog (and v1 districts).
 */
import { shipCall } from './api';
import type { LocationItem } from '../../../../shared/integrations/nhanhship/types';

const v1Provinces: { items: LocationItem[]; loading: Promise<LocationItem[]> | null } = { items: [], loading: null };
const v1Wards = new Map<number, LocationItem[]>();
const v1WardsLoading = new Map<number, Promise<LocationItem[]>>();

export async function loadV1Provinces(): Promise<LocationItem[]> {
  if (v1Provinces.items.length) return v1Provinces.items;
  if (v1Provinces.loading) return v1Provinces.loading;
  v1Provinces.loading = (async () => {
    const res = await shipCall<{ items: LocationItem[] }>('getProvinces', { version: 'v1' });
    if (res.ok && Array.isArray(res.data?.items)) v1Provinces.items = res.data.items;
    return v1Provinces.items;
  })().finally(() => { v1Provinces.loading = null; });
  return v1Provinces.loading;
}

export async function loadV1Wards(districtId: number): Promise<LocationItem[]> {
  const cached = v1Wards.get(districtId);
  if (cached) return cached;
  const pending = v1WardsLoading.get(districtId);
  if (pending) return pending;
  const run = (async () => {
    const res = await shipCall<{ items: LocationItem[] }>('getWards', { districtId, version: 'v1' });
    const items = res.ok && Array.isArray(res.data?.items) ? res.data.items : [];
    if (items.length) v1Wards.set(districtId, items);
    return items;
  })().finally(() => { v1WardsLoading.delete(districtId); });
  v1WardsLoading.set(districtId, run);
  return run;
}
