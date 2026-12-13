/**
 * Carrier logos of Ship Nhanh (src/assets/integrations/nhanhship/carriers/<key>.png): the map by key, the key of a carrier
 * name sent by Nhanh ("Viettel Post", "J&T Express", "Shopee Xpress"...), and the tile that draws one. Unknown carriers
 * get their first letter on the same tile, never an empty box.
 */
import React from 'react';
import { cn } from '@/lib/cn';
import { foldSearchText } from '@/components/ui/select';
import spxExpressLogo from '../../../../../assets/integrations/nhanhship/carriers/spx-express.png';
import ghnLogo from '../../../../../assets/integrations/nhanhship/carriers/ghn.png';
import jtExpressLogo from '../../../../../assets/integrations/nhanhship/carriers/jt-express.png';
import viettelPostLogo from '../../../../../assets/integrations/nhanhship/carriers/viettel-post.png';
import vietnamPostLogo from '../../../../../assets/integrations/nhanhship/carriers/vietnam-post.png';
import bestExpressLogo from '../../../../../assets/integrations/nhanhship/carriers/best-express.png';
import ninjaVanLogo from '../../../../../assets/integrations/nhanhship/carriers/ninja-van.png';
import ahamoveLogo from '../../../../../assets/integrations/nhanhship/carriers/ahamove.png';
import grabExpressLogo from '../../../../../assets/integrations/nhanhship/carriers/grab-express.png';
import xanhSmLogo from '../../../../../assets/integrations/nhanhship/carriers/xanh-sm.png';

/** Logo per carrier key (the keys of SHIP_INTRO_CARRIERS). */
export const CARRIER_LOGO_URLS: Readonly<Record<string, string>> = {
  'spx-express': spxExpressLogo,
  ghn: ghnLogo,
  'jt-express': jtExpressLogo,
  'viettel-post': viettelPostLogo,
  'vietnam-post': vietnamPostLogo,
  'best-express': bestExpressLogo,
  'ninja-van': ninjaVanLogo,
  ahamove: ahamoveLogo,
  'grab-express': grabExpressLogo,
  'xanh-sm': xanhSmLogo,
};

/** Logo key of a carrier name from Nhanh; null when there is no logo for it. */
export function carrierKeyOf(name: string | null | undefined): string | null {
  // Letters and digits only, without diacritics: "J&T Express" → "jtexpress", "Bưu điện" → "buudien".
  const folded = foldSearchText(String(name ?? '')).replace(/[^a-z0-9]/g, '');
  if (!folded) return null;
  if (folded.includes('spx') || folded.includes('shopee')) return 'spx-express';
  if (folded.includes('ghn') || folded.includes('giaohangnhanh')) return 'ghn';
  if (folded.startsWith('jt') || folded.includes('jnt') || folded.includes('jandt')) return 'jt-express';
  if (folded.includes('viettel')) return 'viettel-post';
  if (folded.includes('vnpost') || folded.includes('vietnampost') || folded.includes('buudien')) return 'vietnam-post';
  if (folded.includes('best')) return 'best-express';
  if (folded.includes('ninja')) return 'ninja-van';
  if (folded.includes('ahamove')) return 'ahamove';
  if (folded.includes('grab')) return 'grab-express';
  if (folded.includes('xanhsm')) return 'xanh-sm';
  return null;
}

/**
 * Wide white tile with a border in both themes (the logos are word marks drawn for a white background).
 * Default 2 × 3.5rem, the size of the rate rows; pass `className` to change it.
 */
export default function CarrierLogo({ name, className }: { name: string | null | undefined; className?: string }) {
  const key = carrierKeyOf(name);
  const url = key ? CARRIER_LOGO_URLS[key] : null;
  const label = String(name ?? '').trim();
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex h-8 w-14 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-white ring-1 ring-black/5',
        className,
      )}
    >
      {url ? (
        <img src={url} alt="" draggable={false} className="max-h-[72%] max-w-[82%] object-contain" />
      ) : (
        // No logo yet: the first letter, dark on the white tile in both themes.
        <span className="text-sm font-semibold uppercase" style={{ color: '#475569' }}>{label.charAt(0) || '?'}</span>
      )}
    </span>
  );
}
