/**
 * Width of a right-hand side panel, resized by dragging its LEFT edge (drag left = wider).
 *
 * While dragging, the width is written straight to the element's `style.width` once per animation frame; React state
 * (and localStorage) only changes on mouseup, so the panel around it is not re-rendered on every mouse move.
 * The width is kept in rem, so it follows the app font size (Cài đặt → Giao diện).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';

export interface PanelResizeBounds {
  defaultRem: number;
  minRem: number;
  maxRem: number;
}

/** Default bounds of the integration quick panel: 26rem, never narrower than today's 20.625rem, never wider than 42rem. */
export const PANEL_RESIZE_DEFAULTS: PanelResizeBounds = Object.freeze({
  defaultRem: 26,
  minRem: 20.625,
  maxRem: 42,
});

/** Storage key of the integration quick panel; read by the hook, written on release. */
export const INTEGRATION_PANEL_WIDTH_KEY = 'deplao:integration-panel-width';

/** A width in rem, kept inside the bounds; a broken value falls back to the default. */
export function clampPanelWidthRem(value: unknown, bounds: PanelResizeBounds = PANEL_RESIZE_DEFAULTS): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return bounds.defaultRem;
  return Math.min(bounds.maxRem, Math.max(bounds.minRem, numeric));
}

/** CSS px → rem with the root font size (missing / broken root size counts as 16px). */
export function pxToRem(px: number, rootFontPx: number): number {
  const root = Number(rootFontPx);
  const base = Number.isFinite(root) && root > 0 ? root : 16;
  return Number(px) / base;
}

/** The stored width, clamped; missing, empty or broken → the default (26rem). */
export function panelWidthRemFromStorage(
  raw: string | null | undefined,
  bounds: PanelResizeBounds = PANEL_RESIZE_DEFAULTS,
): number {
  const text = String(raw ?? '').trim();
  const numeric = text ? Number(text) : NaN;
  if (!Number.isFinite(numeric) || numeric <= 0) return bounds.defaultRem;
  return clampPanelWidthRem(numeric, bounds);
}

/**
 * Width to save after a drag: the width asked for, capped by what actually rendered. The panel is `maxWidth: 100%` of
 * the chat area, so a narrow window renders less than requested; storing the rendered size keeps the saved value equal
 * to what the shop sees. A panel that already unmounted (no measured size) keeps the request.
 */
export function savedPanelWidthRem(
  requestedRem: number,
  renderedPx: number,
  rootPx: number,
  bounds: PanelResizeBounds = PANEL_RESIZE_DEFAULTS,
): number {
  const requested = clampPanelWidthRem(requestedRem, bounds);
  const measured = Number(renderedPx);
  if (!Number.isFinite(measured) || measured <= 0) return requested;
  return clampPanelWidthRem(Math.min(requested, pxToRem(measured, rootPx)), bounds);
}

function readRootFontPx(): number {
  const value = parseFloat(getComputedStyle(document.documentElement).fontSize);
  return Number.isFinite(value) && value > 0 ? value : 16;
}

export interface UsePanelResizeOptions extends Partial<PanelResizeBounds> {
  /** localStorage key holding the width in rem. */
  storageKey: string;
}

export interface UsePanelResizeResult {
  /** Panel width in rem (React state, only updates on release / reset). */
  widthRem: number;
  resizing: boolean;
  /** Attach to the panel root; the drag writes its inline width. */
  panelRef: React.RefObject<HTMLDivElement | null>;
  /** `onMouseDown` of the drag handle on the panel's left edge. */
  startResize: (event: React.MouseEvent) => void;
  /** Double-click the handle: back to the default width. */
  resetWidth: () => void;
}

export function usePanelResize(options: UsePanelResizeOptions): UsePanelResizeResult {
  const bounds: PanelResizeBounds = {
    defaultRem: options.defaultRem ?? PANEL_RESIZE_DEFAULTS.defaultRem,
    minRem: options.minRem ?? PANEL_RESIZE_DEFAULTS.minRem,
    maxRem: options.maxRem ?? PANEL_RESIZE_DEFAULTS.maxRem,
  };
  const { storageKey } = options;

  const [widthRem, setWidthRem] = useState<number>(() => {
    try {
      return panelWidthRemFromStorage(localStorage.getItem(storageKey), bounds);
    } catch {
      return bounds.defaultRem;
    }
  });
  const [resizing, setResizing] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const resizingRef = useRef(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  // A drag left open by an unmount (panel closed mid-drag) must not keep the listeners or the body styles.
  useEffect(() => () => {
    cleanupRef.current?.();
    cleanupRef.current = null;
  }, []);

  const persist = (value: number) => {
    try { localStorage.setItem(storageKey, String(Math.round(value * 1000) / 1000)); } catch {}
  };

  const startResize = useCallback((event: React.MouseEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    cleanupRef.current?.();
    resizingRef.current = true;
    setResizing(true);

    const rootPx = readRootFontPx();
    const startX = event.clientX;
    const startWidthPx = panelRef.current?.getBoundingClientRect().width || widthRem * rootPx;
    const widthAt = (x: number) => clampPanelWidthRem(
      // Left edge: moving the pointer left widens the panel.
      pxToRem(startWidthPx + (startX - x), rootPx),
      bounds,
    );

    let lastX = startX;
    let frame = 0;
    const onMouseMove = (ev: MouseEvent) => {
      if (!resizingRef.current) return;
      lastX = ev.clientX;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (panelRef.current) panelRef.current.style.width = `${widthAt(lastX)}rem`;
      });
    };
    const finish = () => {
      resizingRef.current = false;
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      setResizing(false);
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      cleanupRef.current = null;
      const finalWidth = widthAt(lastX);
      if (panelRef.current) panelRef.current.style.width = `${finalWidth}rem`;
      // maxWidth: 100% can cap the panel on a narrow window: save what is really on screen, not the request.
      const renderedPx = panelRef.current?.getBoundingClientRect().width ?? 0;
      const savedWidth = savedPanelWidthRem(finalWidth, renderedPx, rootPx, bounds);
      // The saved width may equal the state already held (no re-render), so write it straight to the element too:
      // otherwise the DOM keeps the wider `finalWidth` until the next render.
      if (panelRef.current) panelRef.current.style.width = `${savedWidth}rem`;
      setWidthRem(savedWidth);
      persist(savedWidth);
    };
    const onMouseUp = () => finish();

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    cleanupRef.current = () => {
      resizingRef.current = false;
      if (frame) cancelAnimationFrame(frame);
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
  }, [bounds.defaultRem, bounds.minRem, bounds.maxRem, storageKey, widthRem]);

  const resetWidth = useCallback(() => {
    cleanupRef.current?.();
    cleanupRef.current = null;
    setWidthRem(bounds.defaultRem);
    if (panelRef.current) panelRef.current.style.width = `${bounds.defaultRem}rem`;
    persist(bounds.defaultRem);
  }, [bounds.defaultRem, storageKey]);

  return { widthRem, resizing, panelRef, startResize, resetWidth };
}
