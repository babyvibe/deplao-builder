/**
 * Pure model helpers for RichTextInput (no DOM). A model is the ParsedMarkup shape:
 * clean text + style ranges { start, len, st } using the zca-js style codes
 * (b, i, u, s, c_<hex> colours, f_<n> sizes). Offsets are UTF-16 units, like String#length.
 */
import { markupCharStyles, MARKUP_STYLE_ORDER } from '../../../services/crm/message-markup';
import type { MarkupStyle, ParsedMarkup } from '../../../services/crm/message-markup';

export type RichTextModel = ParsedMarkup;

export const EMPTY_RICH_MODEL: RichTextModel = { text: '', styles: [] };

/** Colour codes are exclusive with each other, so are size codes. */
export function styleGroup(code: string): string | null {
  if (code.startsWith('c_')) return 'c_';
  if (code.startsWith('f_')) return 'f_';
  return null;
}

/** Adds `code` to a set, removing any other code of the same exclusive group. */
function addExclusive(set: Set<string>, code: string): void {
  const group = styleGroup(code);
  if (group) for (const c of [...set]) if (c !== code && c.startsWith(group)) set.delete(c);
  set.add(code);
}

/** Style set of every UTF-16 unit of the text. */
export function charStyleSets(model: RichTextModel): Set<string>[] {
  return markupCharStyles(model);
}

/** Builds a normalized model from text + one style set per character. */
export function fromCharSets(text: string, sets: ReadonlyArray<ReadonlySet<string>>): RichTextModel {
  const styles: MarkupStyle[] = [];
  const codes = new Set<string>();
  for (let i = 0; i < text.length; i++) sets[i]?.forEach((c) => codes.add(c));
  const ordered = [
    ...MARKUP_STYLE_ORDER.filter((c) => codes.has(c)),
    ...[...codes].filter((c) => !MARKUP_STYLE_ORDER.includes(c)).sort(),
  ];
  for (const code of ordered) {
    let i = 0;
    while (i < text.length) {
      if (!sets[i]?.has(code)) { i++; continue; }
      let j = i + 1;
      while (j < text.length && sets[j]?.has(code)) j++;
      styles.push({ start: i, len: j - i, st: code });
      i = j;
    }
  }
  styles.sort((a, b) => a.start - b.start || ordered.indexOf(a.st) - ordered.indexOf(b.st));
  return { text, styles };
}

/** Merges touching / overlapping ranges of the same code, drops empty and out-of-range ones. */
export function normalize(model: RichTextModel): RichTextModel {
  return fromCharSets(model.text, charStyleSets(model));
}

/**
 * Styles a caret at `offset` inherits: those of the character before it, or of the first
 * character when the caret is at the start.
 */
export function stylesAt(model: RichTextModel, offset: number): Set<string> {
  const n = model.text.length;
  if (n === 0) return new Set();
  const idx = Math.min(n - 1, Math.max(0, offset - 1));
  return charStyleSets(model)[idx] ?? new Set();
}

/** Styles shared by every character of [start, end); a collapsed range falls back to stylesAt. */
export function commonStyles(model: RichTextModel, start: number, end: number): Set<string> {
  const [s, e] = clampRange(model, start, end);
  if (s === e) return stylesAt(model, s);
  const sets = charStyleSets(model);
  const out = new Set(sets[s]);
  for (let i = s + 1; i < e && out.size; i++) for (const c of [...out]) if (!sets[i].has(c)) out.delete(c);
  return out;
}

/**
 * Toggles `code` on [start, end): when every character already has it, it is removed,
 * otherwise it is added (replacing another colour / size of the same group).
 */
export function toggleStyle(model: RichTextModel, start: number, end: number, code: string): RichTextModel {
  const [s, e] = clampRange(model, start, end);
  if (s === e) return model;
  const sets = charStyleSets(model);
  let all = true;
  for (let i = s; i < e; i++) if (!sets[i].has(code)) { all = false; break; }
  for (let i = s; i < e; i++) {
    if (all) sets[i].delete(code);
    else addExclusive(sets[i], code);
  }
  return fromCharSets(model.text, sets);
}

/** Toggles `code` in a style set (pending caret styles), honouring the exclusive groups. */
export function toggleInSet(set: ReadonlySet<string>, code: string): Set<string> {
  const next = new Set(set);
  if (next.has(code)) next.delete(code);
  else addExclusive(next, code);
  return next;
}

/** Sets exactly `codes` on every character of [start, end). */
export function setRangeStyles(
  model: RichTextModel,
  start: number,
  end: number,
  codes: Iterable<string>,
): RichTextModel {
  const [s, e] = clampRange(model, start, end);
  if (s === e) return model;
  const list = [...codes];
  const sets = charStyleSets(model);
  for (let i = s; i < e; i++) sets[i] = new Set(list);
  return fromCharSets(model.text, sets);
}

/**
 * Replaces [start, end) with `inserted`, every inserted character getting `codes`.
 * Styles after the range shift by the length difference.
 */
export function replaceRange(
  model: RichTextModel,
  start: number,
  end: number,
  inserted: string,
  codes: Iterable<string> = [],
): RichTextModel {
  const [s, e] = clampRange(model, start, end);
  const sets = charStyleSets(model);
  const list = [...codes];
  const insertedSets = Array.from({ length: inserted.length }, () => new Set(list));
  const text = model.text.slice(0, s) + inserted + model.text.slice(e);
  return fromCharSets(text, [...sets.slice(0, s), ...insertedSets, ...sets.slice(e)]);
}

/** True when both models have the same text and the same style on every character. */
export function sameModel(a: RichTextModel, b: RichTextModel): boolean {
  if (a.text !== b.text) return false;
  const sa = charStyleSets(a);
  const sb = charStyleSets(b);
  for (let i = 0; i < sa.length; i++) {
    if (sa[i].size !== sb[i].size) return false;
    for (const c of sa[i]) if (!sb[i].has(c)) return false;
  }
  return true;
}

function clampRange(model: RichTextModel, start: number, end: number): [number, number] {
  const n = model.text.length;
  const a = Math.max(0, Math.min(n, start));
  const b = Math.max(0, Math.min(n, end));
  return a <= b ? [a, b] : [b, a];
}
