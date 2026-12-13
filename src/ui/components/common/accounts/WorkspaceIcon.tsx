/**
 * Workspace mark: an SVG glyph on a tinted tile (topbar switcher, workspace settings), plus the picker of those glyphs.
 * `workspace.icon` stores a key of WORKSPACE_ICON_KEYS. Older workspaces stored an emoji (🏠 / 👤 by default): the common
 * ones map to a glyph, anything else falls back to the type (home on this machine, person for an employee connection).
 */
import React, { useRef } from 'react';
import { cn } from '@/lib/cn';
import { BriefcaseIcon, HomeIcon, PackageIcon, StarIcon, StoreIcon, TruckIcon, UserIcon, UsersIcon } from '@/components/common/icons';
import { tr } from '../../../../shared/i18n';

export const WORKSPACE_ICON_KEYS = ['home', 'store', 'briefcase', 'users', 'user', 'package', 'truck', 'star'] as const;
export type WorkspaceIconKey = (typeof WORKSPACE_ICON_KEYS)[number];
type WorkspaceType = 'local' | 'remote';

const GLYPHS: Record<WorkspaceIconKey, (props: { className?: string }) => React.ReactElement> = {
  home: HomeIcon,
  store: StoreIcon,
  briefcase: BriefcaseIcon,
  users: UsersIcon,
  user: UserIcon,
  package: PackageIcon,
  truck: TruckIcon,
  star: StarIcon,
};

/** Emoji saved by older versions (and the old defaults) → the closest glyph. Variation selectors are stripped first. */
const LEGACY_EMOJI: Record<string, WorkspaceIconKey> = {
  '🏠': 'home', '🏡': 'home', '🏘': 'home',
  '🏪': 'store', '🛒': 'store', '🛍': 'store', '🏬': 'store',
  '💼': 'briefcase', '🏢': 'briefcase', '🏭': 'briefcase', '🏦': 'briefcase',
  '👥': 'users', '👪': 'users',
  '👤': 'user', '🧑': 'user', '👨': 'user', '👩': 'user', '🧑‍💼': 'user', '👨‍💼': 'user', '👩‍💼': 'user',
  '📦': 'package', '🚚': 'truck', '🛵': 'truck',
  '⭐': 'star', '🌟': 'star', '✨': 'star',
};

function isIconKey(value: string): value is WorkspaceIconKey {
  return (WORKSPACE_ICON_KEYS as readonly string[]).includes(value);
}

/** Glyph key to draw for a stored `icon` value. */
export function workspaceIconKey(icon: string | null | undefined, type?: WorkspaceType | string | null): WorkspaceIconKey {
  const raw = String(icon ?? '').trim();
  if (isIconKey(raw)) return raw;
  const legacy = LEGACY_EMOJI[raw.replace(/\uFE0F/g, '')];
  if (legacy) return legacy;
  return type === 'remote' ? 'user' : 'home';
}

/** Name of a glyph (tooltip and screen readers). */
export function workspaceIconName(key: WorkspaceIconKey): string {
  switch (key) {
    case 'home': return tr('Nhà');
    case 'store': return tr('Cửa hàng');
    case 'briefcase': return tr('Công ty');
    case 'users': return tr('Nhóm');
    case 'user': return tr('Cá nhân');
    case 'package': return tr('Kho hàng');
    case 'truck': return tr('Giao hàng');
    case 'star': return tr('Ngôi sao');
    default: return '';
  }
}

export type WorkspaceIconSize = 'xs' | 'sm' | 'md' | 'lg';

const TILE: Record<WorkspaceIconSize, string> = {
  xs: 'size-5 rounded-md',
  sm: 'size-7 rounded-lg',
  md: 'size-8 rounded-lg',
  lg: 'size-9 rounded-lg',
};

const GLYPH: Record<WorkspaceIconSize, string> = {
  xs: 'size-3.5',
  sm: 'size-4',
  md: 'size-[1.125rem]',
  lg: 'size-5',
};

export default function WorkspaceIcon({ icon, type, size = 'md', className }: {
  icon?: string | null;
  type?: WorkspaceType | string | null;
  size?: WorkspaceIconSize;
  className?: string;
}) {
  const Glyph = GLYPHS[workspaceIconKey(icon, type)];
  return (
    <span aria-hidden="true" className={cn('flex shrink-0 items-center justify-center bg-primary/10 text-primary', TILE[size], className)}>
      <Glyph className={GLYPH[size]} />
    </span>
  );
}

/**
 * One row of glyph buttons (radio group): arrow keys move and pick, Tab enters on the picked one.
 * `value` may be a legacy emoji or empty: the glyph it resolves to is shown as picked.
 */
export function WorkspaceIconPicker({ value, type, onChange, disabled = false, id }: {
  value: string | null | undefined;
  type?: WorkspaceType | string | null;
  onChange: (key: WorkspaceIconKey) => void;
  disabled?: boolean;
  id?: string;
}) {
  const current = workspaceIconKey(value, type);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = -1;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % WORKSPACE_ICON_KEYS.length;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + WORKSPACE_ICON_KEYS.length) % WORKSPACE_ICON_KEYS.length;
    if (next < 0) return;
    event.preventDefault();
    onChange(WORKSPACE_ICON_KEYS[next]);
    buttons.current[next]?.focus();
  };

  return (
    <div id={id} role="radiogroup" aria-label={tr('Biểu tượng')} className="flex flex-wrap gap-2">
      {WORKSPACE_ICON_KEYS.map((key, index) => {
        const Glyph = GLYPHS[key];
        const picked = key === current;
        const name = workspaceIconName(key);
        return (
          <button
            key={key}
            ref={(node) => { buttons.current[index] = node; }}
            type="button"
            role="radio"
            aria-checked={picked}
            aria-label={name}
            title={name}
            disabled={disabled}
            tabIndex={picked ? 0 : -1}
            onClick={() => onChange(key)}
            onKeyDown={(event) => onKeyDown(event, index)}
            className={cn(
              'press flex size-10 items-center justify-center rounded-lg border bg-field transition-[border-color,background-color,color] duration-150',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-card',
              picked ? 'border-primary bg-primary/10 text-primary ring-2 ring-primary/20' : 'border-input text-muted-foreground hover:border-border-strong hover:text-foreground',
              disabled && 'cursor-not-allowed opacity-50',
            )}
          >
            <Glyph className="size-5" />
          </button>
        );
      })}
    </div>
  );
}
