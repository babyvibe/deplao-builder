/**
 * Icons of integration shortcuts pinned to the composer toolbar. A pin stores an icon id; older pins stored an emoji or
 * an id of the former toolbar picker, both still map to the same icons.
 */
import React from 'react';
import {
  AwardIcon, BellIcon, BookmarkIcon, ChartIcon, ChatIcon, CheckIcon, ClipboardListIcon, CreditCardIcon, DollarIcon,
  EditIcon, FileTextIcon, FolderIcon, GiftIcon, GlobeIcon, KeyIcon, LightbulbIcon, LightningIcon, LinkIcon, MapPinIcon,
  PackageIcon, PinIcon, PluginIcon, RefreshIcon, SearchIcon, SettingsIcon, ShoppingCartIcon, SmartphoneIcon, StarIcon,
  StoreIcon, TagIcon, TargetIcon, TrendingUpIcon, TruckIcon, TruckPlusIcon, UserIcon,
} from '@/components/common/icons';

type PinIconComponent = (props: { className?: string }) => React.ReactElement;

const PIN_ICONS: { id: string; Icon: PinIconComponent }[] = [
  { id: 'shopping-cart', Icon: ShoppingCartIcon },
  { id: 'package', Icon: PackageIcon },
  { id: 'search', Icon: SearchIcon },
  { id: 'user', Icon: UserIcon },
  { id: 'clipboard', Icon: ClipboardListIcon },
  { id: 'credit-card', Icon: CreditCardIcon },
  { id: 'truck', Icon: TruckIcon },
  { id: 'truck-plus', Icon: TruckPlusIcon },
  { id: 'chart', Icon: ChartIcon },
  { id: 'dollar', Icon: DollarIcon },
  { id: 'store', Icon: StoreIcon },
  { id: 'lightning', Icon: LightningIcon },
  { id: 'link', Icon: LinkIcon },
  { id: 'plugin', Icon: PluginIcon },
  { id: 'star', Icon: StarIcon },
  { id: 'pin', Icon: PinIcon },
  { id: 'tag', Icon: TagIcon },
  { id: 'edit', Icon: EditIcon },
  { id: 'target', Icon: TargetIcon },
  { id: 'settings', Icon: SettingsIcon },
  { id: 'globe', Icon: GlobeIcon },
  { id: 'map-pin', Icon: MapPinIcon },
  { id: 'file-text', Icon: FileTextIcon },
  { id: 'key', Icon: KeyIcon },
  { id: 'phone', Icon: SmartphoneIcon },
  { id: 'check', Icon: CheckIcon },
  { id: 'bell', Icon: BellIcon },
  { id: 'folder', Icon: FolderIcon },
  { id: 'lightbulb', Icon: LightbulbIcon },
  { id: 'refresh', Icon: RefreshIcon },
  { id: 'trending', Icon: TrendingUpIcon },
  { id: 'gift', Icon: GiftIcon },
  { id: 'chat', Icon: ChatIcon },
  { id: 'bookmark', Icon: BookmarkIcon },
  { id: 'award', Icon: AwardIcon },
];

/** Icon ids a pin can be given (the pickers in the integration panel and on the toolbar). */
export const PIN_ICON_IDS: readonly string[] = PIN_ICONS.map(item => item.id);

/** Older stored values → current ids. */
const LEGACY_PIN_ICONS: Record<string, string> = {
  '🛒': 'shopping-cart', '📦': 'package', '🔍': 'search', '👤': 'user', '📋': 'clipboard', '💳': 'credit-card',
  '🚚': 'truck', '📊': 'chart', '💰': 'dollar', '🏪': 'store', '🟢': 'package', '🍽️': 'package', '⚡': 'lightning',
  '🔗': 'link', '🔌': 'plugin', '⭐': 'star', '📌': 'pin', '🏷️': 'tag', '✏️': 'edit', '📝': 'edit', '🎯': 'target',
  '⚙️': 'settings', '🌐': 'globe', '📍': 'map-pin', '🧾': 'file-text', '🗂️': 'file-text', '📈': 'chart',
  'package-box': 'package', cart: 'shopping-cart', credit: 'credit-card',
};

/** Current icon id of a stored value, or null when it is not a known icon (then the value is drawn as text). */
export function pinIconId(stored: string | null | undefined): string | null {
  const value = String(stored || '').trim();
  if (!value) return null;
  if (PIN_ICON_IDS.includes(value)) return value;
  return LEGACY_PIN_ICONS[value] || null;
}

/** The icon of a pin; an unknown value (a custom emoji) is drawn as it is. */
export function renderPinIcon(stored: string, className = 'w-4 h-4'): React.ReactNode {
  const id = pinIconId(stored);
  const item = id ? PIN_ICONS.find(entry => entry.id === id) : null;
  if (item) return <item.Icon className={className} />;
  return <span className="text-base leading-none">{stored}</span>;
}
