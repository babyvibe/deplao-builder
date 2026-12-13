/**
 * Ship Nhanh pickup warehouses, split the way the screens use them:
 * - `visible`: lists and pickers (a replaced warehouse only while a page still picks up there);
 * - `hidden`: replaced warehouses no page uses (hidden by the app, still active on Nhanh);
 * - `all`: names by id (old orders keep the id of the warehouse they were created from).
 */
import { useMemo } from 'react';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import { hiddenWarehouses, visibleWarehouses } from '../../../shared/integrations/nhanhship/warehouses';
import type { SenderAddress } from '../../../shared/integrations/nhanhship/types';

export interface ShipWarehouses {
  all: SenderAddress[];
  visible: SenderAddress[];
  hidden: SenderAddress[];
}

export function useShipWarehouses(): ShipWarehouses {
  const all = useNhanhShipStore((s) => s.senderAddresses);
  const pages = useNhanhShipStore((s) => s.state?.pages);
  return useMemo(() => ({
    all,
    visible: visibleWarehouses(all, pages),
    hidden: hiddenWarehouses(all, pages),
  }), [all, pages]);
}
