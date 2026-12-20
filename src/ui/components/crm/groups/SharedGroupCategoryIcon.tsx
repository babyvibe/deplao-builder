/**
 * Line icon of a shared-group category. The backend still sends an emoji with each category; screens draw a line icon
 * by the stable category id instead (an unknown id gets a folder).
 */
import React from 'react';
import {
  ActivityIcon, AwardIcon, BookIcon, BoxIcon, BriefcaseIcon, CoffeeIcon, FolderIcon, GlobeIcon, HeartIcon, HomeIcon,
  MonitorIcon, PackageIcon, SmartphoneIcon, SmileIcon, SparklesIcon, StoreIcon, TagIcon, TruckIcon,
} from '@/components/common/icons';

type IconComponent = (props: { className?: string }) => React.ReactElement;

const CATEGORY_ICON: Record<number, IconComponent> = {
  1: BriefcaseIcon, // Business
  2: HomeIcon, // Real estate
  3: BookIcon, // Education
  4: MonitorIcon, // Technology
  5: ActivityIcon, // Health
  6: GlobeIcon, // Travel
  7: CoffeeIcon, // Food and drink
  8: TagIcon, // Fashion
  9: SparklesIcon, // Cosmetics
  10: PackageIcon, // Supplements
  11: SmileIcon, // Mother and baby
  12: BoxIcon, // Furniture
  13: TruckIcon, // Cars and motorbikes
  14: SmartphoneIcon, // Electronics
  15: AwardIcon, // Sports
  16: HeartIcon, // Pets
  17: StoreIcon, // Restaurants and hotels
  99: FolderIcon, // Other
};

export default function SharedGroupCategoryIcon({ id, className }: { id: number; className?: string }) {
  const Icon = CATEGORY_ICON[id] || FolderIcon;
  return <Icon className={className} />;
}
