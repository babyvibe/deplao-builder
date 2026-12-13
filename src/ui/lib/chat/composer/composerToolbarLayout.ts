/**
 * Composer toolbar layout: which tools sit on the row and which live in the ⋯ menu, in the user's order.
 *
 * - Tool ids: the built-in tools below, `pin:<shortcutId>` for integration shortcuts pinned from the integration panel and
 *   `plugin:<pluginId>::<buttonId>` for plugin composer buttons.
 * - A tool hidden from the row is never gone: it moves into the ⋯ menu.
 * - The saved layout is applied to the tools that exist now: removed pins / plugins drop out, tools that are new
 *   (a fresh pin, a plugin button, a tool added by an update) take their default place.
 * - Whether a tool can be used in the open conversation (channel, permission, group only…) is decided at render time,
 *   the layout keeps every tool.
 */

export type ComposerToolPlace = 'bar' | 'more';

export interface ComposerToolbarLayout {
  bar: string[];
  more: string[];
}

/** Built-in tools on the row, in their default order. */
export const COMPOSER_BAR_TOOLS = [
  'sticker', 'image', 'file', 'video', 'voice', 'format', 'contactCard', 'bankCard', 'catalog',
  'quickMessages', 'notes', 'labels', 'ai',
] as const;

/** Built-in tools in the ⋯ menu, in their default order. */
export const COMPOSER_MORE_TOOLS = ['poll', 'reminder', 'integrations'] as const;

export type ComposerBuiltinTool = typeof COMPOSER_BAR_TOOLS[number] | typeof COMPOSER_MORE_TOOLS[number];

export const PIN_TOOL_PREFIX = 'pin:';
export const PLUGIN_TOOL_PREFIX = 'plugin:';

export const pinToolId = (shortcutId: string): string => `${PIN_TOOL_PREFIX}${shortcutId}`;
export const pluginToolId = (pluginId: string, buttonId: string): string => `${PLUGIN_TOOL_PREFIX}${pluginId}::${buttonId}`;
export const isPinTool = (id: string): boolean => id.startsWith(PIN_TOOL_PREFIX);
export const isPluginTool = (id: string): boolean => id.startsWith(PLUGIN_TOOL_PREFIX);

const MAX_ID_LENGTH = 300;

/** Default layout for the tools that exist now: plugin buttons after the catalog, pinned shortcuts after the labels. */
export function defaultComposerToolbarLayout(pinIds: string[] = [], pluginIds: string[] = []): ComposerToolbarLayout {
  const bar: string[] = [];
  for (const id of COMPOSER_BAR_TOOLS) {
    if (id === 'quickMessages') bar.push(...pluginIds);
    if (id === 'ai') bar.push(...pinIds);
    bar.push(id);
  }
  return { bar: unique(bar), more: [...COMPOSER_MORE_TOOLS] };
}

/** A layout read back from storage, or null when it is not one. */
export function parseComposerToolbarLayout(raw: unknown): ComposerToolbarLayout | null {
  if (!raw || typeof raw !== 'object') return null;
  const { bar, more } = raw as { bar?: unknown; more?: unknown };
  if (!Array.isArray(bar) || !Array.isArray(more)) return null;
  const clean = (list: unknown[]) => list.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= MAX_ID_LENGTH);
  return { bar: clean(bar), more: clean(more) };
}

/**
 * The saved layout applied to the tools that exist now (`defaults` = default layout of those tools).
 * Unknown and repeated ids are dropped (the row wins over the menu); a missing tool goes next to its nearest default
 * neighbour in its default list: after the closest earlier one, else before the closest later one, else at the end.
 */
export function resolveComposerToolbarLayout(saved: ComposerToolbarLayout | null, defaults: ComposerToolbarLayout): ComposerToolbarLayout {
  if (!saved) return { bar: [...defaults.bar], more: [...defaults.more] };
  const known = new Set([...defaults.bar, ...defaults.more]);
  const placed = new Set<string>();
  const keep = (list: string[]) => list.filter((id) => {
    if (!known.has(id) || placed.has(id)) return false;
    placed.add(id);
    return true;
  });
  const result: ComposerToolbarLayout = { bar: keep(saved.bar), more: keep(saved.more) };

  for (const place of ['bar', 'more'] as const) {
    const defaultList = defaults[place];
    const target = result[place];
    defaultList.forEach((id, i) => {
      if (placed.has(id)) return;
      let at = -1;
      for (let j = i - 1; j >= 0 && at < 0; j--) {
        const k = target.indexOf(defaultList[j]);
        if (k >= 0) at = k + 1;
      }
      for (let j = i + 1; j < defaultList.length && at < 0; j++) {
        const k = target.indexOf(defaultList[j]);
        if (k >= 0) at = k;
      }
      target.splice(at < 0 ? target.length : at, 0, id);
      placed.add(id);
    });
  }
  return result;
}

/**
 * Moves a tool into a list, right before `beforeId` (at the end when it is null or not in that list). Before itself =
 * where it already is: nothing moves.
 */
export function moveComposerTool(layout: ComposerToolbarLayout, id: string, place: ComposerToolPlace, beforeId: string | null): ComposerToolbarLayout {
  if (beforeId === id && layout[place].includes(id)) return { bar: [...layout.bar], more: [...layout.more] };
  const result: ComposerToolbarLayout = {
    bar: layout.bar.filter(x => x !== id),
    more: layout.more.filter(x => x !== id),
  };
  const target = result[place];
  const at = beforeId ? target.indexOf(beforeId) : -1;
  target.splice(at < 0 ? target.length : at, 0, id);
  return result;
}

/** One step up (-1) or down (+1) inside its list; unchanged at either end. */
export function stepComposerTool(layout: ComposerToolbarLayout, id: string, step: -1 | 1): ComposerToolbarLayout {
  const place: ComposerToolPlace | null = layout.bar.includes(id) ? 'bar' : layout.more.includes(id) ? 'more' : null;
  if (!place) return layout;
  const list = layout[place];
  const index = list.indexOf(id);
  if (step < 0) {
    if (index <= 0) return layout;
    return moveComposerTool(layout, id, place, list[index - 1]);
  }
  if (index >= list.length - 1) return layout;
  return moveComposerTool(layout, id, place, list[index + 2] ?? null);
}

/** Row ↔ ⋯ menu: a tool shown again goes to the end of the row, a hidden one to the end of the menu. */
export function toggleComposerTool(layout: ComposerToolbarLayout, id: string): ComposerToolbarLayout {
  return moveComposerTool(layout, id, layout.bar.includes(id) ? 'more' : 'bar', null);
}

/** Same tools in the same places and order. */
export function sameComposerToolbarLayout(a: ComposerToolbarLayout, b: ComposerToolbarLayout): boolean {
  return a.bar.length === b.bar.length && a.more.length === b.more.length
    && a.bar.every((id, i) => b.bar[i] === id) && a.more.every((id, i) => b.more[i] === id);
}

/**
 * Tools to draw for the open conversation: only the usable ones. While a voice message is recording, the voice button
 * stays on the row (it is the stop button and carries the timer) even when the user put it in the menu.
 */
export function visibleComposerTools(
  layout: ComposerToolbarLayout,
  isAvailable: (id: string) => boolean,
  recording = false,
): ComposerToolbarLayout {
  const bar = layout.bar.filter(isAvailable);
  let more = layout.more.filter(isAvailable);
  if (recording && !bar.includes('voice') && more.includes('voice')) {
    bar.push('voice');
    more = more.filter(id => id !== 'voice');
  }
  return { bar, more };
}

function unique(list: string[]): string[] {
  return Array.from(new Set(list));
}
