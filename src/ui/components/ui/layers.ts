/**
 * Kit layers (Dialog, Popover, DropdownMenu) are drawn in `<body>`, not inside the component that opens them. A floating
 * panel that closes on a press outside itself would therefore disappear under its own calendar, select list, form or
 * confirmation. Its handler asks `isInLayerAbove` first:
 *
 * ```ts
 * const handler = (e: MouseEvent) => {
 *   if (panelRef.current?.contains(e.target as Node) || isInLayerAbove(e.target, panelRef.current)) return;
 *   onClose();
 * };
 * ```
 */
const POPUP_SELECTOR = '[data-kit-pop]';
const LAYER_SELECTOR = `[data-dialog-overlay], ${POPUP_SELECTOR}`;
const DOCUMENT_POSITION_FOLLOWING = 4;

function isAbove(target: EventTarget | null, panel: Element | null, selector: string): boolean {
  const element = target as Element | null;
  const layer = typeof element?.closest === 'function' ? element.closest(selector) : null;
  if (!layer || !panel) return !!layer;
  // A layer is appended to <body> when it opens: one on top of the panel comes after it and does not contain it.
  return (panel.compareDocumentPosition(layer) & DOCUMENT_POSITION_FOLLOWING) !== 0;
}

/** `target` is in a dialog (its panel or its backdrop), a popover or a menu opened on top of `panel`. */
export function isInLayerAbove(target: EventTarget | null, panel: Element | null): boolean {
  return isAbove(target, panel, LAYER_SELECTOR);
}

/** Popovers and menus only. For the kit Popover: a menu opened inside it keeps it open, a dialog does not. */
export function isInPopupAbove(target: EventTarget | null, panel: Element | null): boolean {
  return isAbove(target, panel, POPUP_SELECTOR);
}
