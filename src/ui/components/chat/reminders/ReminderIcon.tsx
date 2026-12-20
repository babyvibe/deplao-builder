import React from 'react';
import {
  BellIcon, CalendarIcon, ClipboardListIcon, ClockIcon, LightbulbIcon, PushPinIcon,
  SparklesIcon, StarIcon, SunIcon, TargetIcon, UsersIcon,
} from '@/components/common/icons';

/**
 * Line icons for the emoji a reminder carries. The emoji stays the stored value (it is what Zalo receives and what
 * reminders made in the Zalo app carry); screens draw it as an icon. An emoji outside this table is drawn as it is,
 * at the surrounding font size.
 */
const REMINDER_ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  '⏰': ClockIcon,
  '📅': CalendarIcon,
  '🔔': BellIcon,
  '⭐': StarIcon,
  '📌': PushPinIcon,
  '💡': LightbulbIcon,
  '🎯': TargetIcon,
  '🎉': SparklesIcon,
  // ERP event reminders (ERP_EVENT_EMOJI in lib/erp/erpReminder.ts)
  '👥': UsersIcon,
  '📋': ClipboardListIcon,
  '🌴': SunIcon,
};

/** The emoji the reminder form offers, in display order. */
export const REMINDER_EMOJI_CHOICES = ['⏰', '📅', '🔔', '⭐', '📌', '💡', '🎯', '🎉'];

export function ReminderIcon({ emoji, className }: { emoji: string; className?: string }) {
  const Icon = REMINDER_ICONS[(emoji || '').replace(/\uFE0F/g, '')];
  if (Icon) return <Icon className={className} />;
  return <>{emoji}</>;
}
