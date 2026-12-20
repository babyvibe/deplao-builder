/**
 * One look for the two filter menus above the conversation list: the "Nhãn" list (LabelFilterMenu) and the ⋮ menu
 * ("Bộ lọc khác"). Same sizes as the kit DropdownMenu: text 0.875rem, rows 2rem high, icons 1rem, group titles
 * 0.75rem. Both panels pad 0.375rem (p-1.5) and the rows round inside it.
 */

/** Panel of the ⋮ menu: the same box as the kit Popover that holds the "Nhãn" list. */
export const FILTER_MENU_PANEL = 'rounded-xl border border-border bg-popover p-1.5 shadow-lg';

/** One row: icon, label, then a count or the check mark on the right. */
export const FILTER_MENU_ROW =
  'flex w-full min-w-0 items-center gap-2 rounded-lg px-3 py-1.5 text-left text-sm text-foreground ' +
  'hover:bg-muted focus-visible:bg-muted focus-visible:outline-none';

/** A filter that is on: a light fill on top of the check mark. */
export const FILTER_MENU_ROW_ON = 'bg-muted/50';

/** Group title ("Cách lọc", "Nhãn Local", "Tự động", "Kênh"). */
export const FILTER_MENU_TITLE = 'px-3 pb-1 pt-2 text-xs font-medium text-subtle-foreground';

/** Line between groups. */
export const FILTER_MENU_GROUP = 'mt-1 border-t border-border pt-1';

/** Check mark at the end of the chosen row. */
export const FILTER_MENU_CHECK = 'ml-auto size-4 shrink-0 text-primary';

/** Count at the end of a row (archived conversations, marked messages). */
export const FILTER_MENU_COUNT =
  'ml-auto min-w-[1.125rem] rounded-full bg-accent px-1.5 text-center text-xs tabular-nums text-foreground';

/** Small text inside a menu panel (the caption above the choices, "Từ" / "Đến"). */
export const FILTER_MENU_CAPTION = 'text-13 text-muted-foreground';
