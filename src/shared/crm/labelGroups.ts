/**
 * Label groups: a Deplao label and a Zalo label with the same name count as ONE label for filtering.
 * Pure (no React, no DB). Test: src/__tests__/crm/labelGroups.test.ts.
 */
export interface LabelLike {
  id: number;
  name: string;
  color?: string;
  emoji?: string;
}

export interface MergedLabel {
  key: string;
  name: string;
  color?: string;
  emoji?: string;
  deplaoIds: number[];
  zaloIds: number[];
}

export interface ChosenLabelGroup {
  key: string;
  name: string;
  deplaoIds: number[];
  zaloIds: number[];
}

/** NFC, trimmed, inner whitespace collapsed, lowercase; diacritics are kept. */
export function labelNameKey(name: string | null | undefined): string {
  return String(name ?? '').normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Deplao labels first (their order), then Zalo-only labels (Zalo order); name/colour/emoji come from the first label of a group. */
export function mergeLabelsByName(deplao: readonly LabelLike[], zalo: readonly LabelLike[]): MergedLabel[] {
  const groups = new Map<string, MergedLabel>();
  const add = (label: LabelLike, source: 'deplaoIds' | 'zaloIds') => {
    const key = labelNameKey(label.name) || `${source === 'deplaoIds' ? 'l' : 'z'}:${label.id}`; // unnamed labels never merge
    let group = groups.get(key);
    if (!group) {
      group = { key, name: label.name, color: label.color, emoji: label.emoji, deplaoIds: [], zaloIds: [] };
      groups.set(key, group);
    }
    if (!group[source].includes(label.id)) group[source].push(label.id);
  };
  deplao.forEach(label => add(label, 'deplaoIds'));
  zalo.forEach(label => add(label, 'zaloIds'));
  return Array.from(groups.values());
}

/** Only the chosen ids, grouped by name, in mergeLabelsByName order; unknown ids come last as their own group ('l:<id>' / 'z:<id>'). */
export function groupChosenLabels(
  chosen: { deplao: readonly number[]; zalo: readonly number[] },
  deplaoLabels: readonly LabelLike[],
  zaloLabels: readonly LabelLike[],
): ChosenLabelGroup[] {
  const deplaoSet = new Set(chosen.deplao.map(Number));
  const zaloSet = new Set(chosen.zalo.map(Number));
  const result: ChosenLabelGroup[] = [];
  for (const group of mergeLabelsByName(deplaoLabels, zaloLabels)) {
    const deplaoIds = group.deplaoIds.filter(id => deplaoSet.has(id));
    const zaloIds = group.zaloIds.filter(id => zaloSet.has(id));
    if (deplaoIds.length === 0 && zaloIds.length === 0) continue;
    result.push({ key: group.key, name: group.name, deplaoIds, zaloIds });
  }
  const knownDeplao = new Set(deplaoLabels.map(label => label.id));
  const knownZalo = new Set(zaloLabels.map(label => label.id));
  for (const id of deplaoSet) {
    if (!knownDeplao.has(id)) result.push({ key: `l:${id}`, name: '', deplaoIds: [id], zaloIds: [] });
  }
  for (const id of zaloSet) {
    if (!knownZalo.has(id)) result.push({ key: `z:${id}`, name: '', deplaoIds: [], zaloIds: [id] });
  }
  return result;
}
