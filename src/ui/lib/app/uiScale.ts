/**
 * Root font size scale for the whole renderer.
 *
 * The whole UI is sized in rem and follows the root font size of <html> (75-200 %, root 12-32 px). The user picks
 * the size in Settings > Appearance, or leaves it on automatic (bigger screens get a bigger root).
 * Sizes written in px do not follow it, so new code uses rem:
 * - rem(px) when the size goes into an inline style: `style={{ width: rem(280) }}`.
 * - scalePx(px) or a DOM measurement when JS does layout math (positions, row heights, menu widths).
 *   Call it where the value is used, not at module load, because the root size can change.
 * - useUiScale() when a component must redraw itself when the root size changes (e.g. charts).
 */
import { useSyncExternalStore } from 'react';
import { appLocale } from '../../../shared/i18n';

/** Root font size (px) that the rem values are based on: 1 rem = 16 px. */
export const BASE_FONT_PX = 16;

/** Manual font size scale range (75-200 %, root 12-32 px), slider step 5 %. */
export const FONT_SCALE_MIN = 0.75;
export const FONT_SCALE_MAX = 2;
export const FONT_SCALE_STEP = 0.05;

/** Upper limit of the automatic scale (150 %, root 24 px). */
export const AUTO_FONT_SCALE_MAX = 1.5;

/** Keys of the `text-<n>` font-size scale in tailwind.config.js (theme.extend.fontSize). */
export const TEXT_SIZE_TOKENS = ['6', '7', '8', '9', '10', '10.5', '11', '11.5', '12', '13', '14', '15'] as const;

/** Convert a px size at the default 16 px root to a rem string: rem(18) === '1.125rem'. */
export function rem(px: number): string {
  return `${+(px / BASE_FONT_PX).toFixed(5)}rem`;
}

/** Snap a scale to the 5 % grid and keep it in the manual range. Not a number: 1. */
export function snapFontScale(scale: number): number {
  if (typeof scale !== 'number' || !Number.isFinite(scale)) return 1;
  const snapped = +(Math.round(scale / FONT_SCALE_STEP) * FONT_SCALE_STEP).toFixed(2);
  return Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, snapped));
}

/**
 * Automatic scale from the screen size: the screen is compared with 1920 x 1080 (the smaller ratio wins),
 * so 1920 x 1080 stays 1 (100 %), 2560 x 1440 gives 1.35 (135 %), and the scale stops at 1.5 (150 %).
 * A side that is not a positive number gives 1.
 */
export function autoFontScale(screenWidth: number, screenHeight: number): number {
  if (!(Number.isFinite(screenWidth) && screenWidth > 0 && Number.isFinite(screenHeight) && screenHeight > 0)) return 1;
  const ratio = Math.min(screenWidth / 1920, screenHeight / 1080);
  return Math.min(AUTO_FONT_SCALE_MAX, Math.max(1, snapFontScale(ratio)));
}

/** Root font size (px) picked automatically from the screen size: BASE_FONT_PX x autoFontScale. */
export function autoRootFontPx(screenWidth: number, screenHeight: number): number {
  return BASE_FONT_PX * autoFontScale(screenWidth, screenHeight);
}

/** Root font size (px) for the current settings: automatic by screen size, or the manual scale x 16 px. */
export function rootFontPxFor(o: { auto: boolean; scale: number; screenWidth: number; screenHeight: number }): number {
  return o.auto ? autoRootFontPx(o.screenWidth, o.screenHeight) : BASE_FONT_PX * o.scale;
}

/** Scale as a percent for the UI, e.g. 1.35 → "135%" (the locale decides the format). */
export function formatFontScale(scale: number): string {
  return new Intl.NumberFormat(appLocale(), { style: 'percent', maximumFractionDigits: 0 }).format(scale);
}

// Cache of the root font size in px, read from the DOM once and then kept in sync by applyRootFontPx.
let cachedRootFontPx: number | null = null;
const listeners = new Set<() => void>();

function readRootFontPx(): number {
  if (typeof document === 'undefined') return BASE_FONT_PX;
  const value = parseFloat(getComputedStyle(document.documentElement).fontSize);
  return Number.isFinite(value) && value > 0 ? value : BASE_FONT_PX;
}

/** Current root font size in px (16 when there is no document or the value is broken). */
export function rootFontPx(): number {
  if (cachedRootFontPx === null) cachedRootFontPx = readRootFontPx();
  return cachedRootFontPx;
}

/** Current scale factor: 1 at the default 16 px root, 2 at 32 px. */
export function uiScale(): number {
  return rootFontPx() / BASE_FONT_PX;
}

/** Multiply a px constant by the current scale, for JS layout math. Call it where the value is used. */
export function scalePx(px: number): number {
  return px * uiScale();
}

/** Set the root font size (px) on <html> and tell the subscribers, only when the value changed. */
export function applyRootFontPx(px: number): void {
  if (typeof document !== 'undefined') {
    document.documentElement.style.fontSize = `${px}px`;
  }
  if (cachedRootFontPx === px) return;
  cachedRootFontPx = px;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Current scale factor as React state: the component re-renders when the root font size changes. */
export function useUiScale(): number {
  return useSyncExternalStore(subscribe, uiScale, () => 1);
}
