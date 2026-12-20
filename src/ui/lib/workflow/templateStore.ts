/**
 * Pure helpers of the workflow template store page: the channel a template installs on, the name shown on a card, the
 * accent-insensitive search and the category counts of the left list.
 */
import type { Channel } from '../../../configs/channels/channelConfig';
import { foldVietnamese } from '../../../shared/workflow/contactPickerSearch';
import type { TemplateCategory, WorkflowTemplate } from '@/components/workflow/templates/workflowTemplates';

export type TemplateCategoryFilter = 'all' | TemplateCategory;
export type TemplateChannelFilter = 'all' | Channel;

export interface TemplateFilter {
  category: TemplateCategoryFilter;
  channel: TemplateChannelFilter;
  search: string;
}

type StoreTemplate = Pick<WorkflowTemplate, 'name' | 'description' | 'tags' | 'category' | 'channel'>;

/** Channel a template installs on. Templates without one are personal Zalo templates. */
export function templateChannel(tpl: Pick<WorkflowTemplate, 'channel'>): Channel {
  return (tpl.channel || 'zalo') as Channel;
}

/** "FB: …", "TG: …" (also with the full-width colon of the Chinese names). */
const CHANNEL_PREFIX = /^(?:FB|TG|WA|IG)\s*[:：]\s*/i;
/** "… (Telegram)" and the like at the end of a name. */
const CHANNEL_SUFFIX = /\s*[(（](?:Telegram|Facebook|Messenger|Zalo|WhatsApp|Instagram)[)）]\s*$/i;

/** Name on a card: without the channel written into it, the channel logo of the card says it. */
export function templateDisplayName(name: string): string {
  const full = String(name ?? '').trim();
  return full.replace(CHANNEL_PREFIX, '').replace(CHANNEL_SUFFIX, '').trim() || full;
}

/** Words of a search, folded (no accents, lower case). */
export function templateSearchWords(search: string): string[] {
  return foldVietnamese(search).split(/\s+/).filter(Boolean);
}

const haystacks = new WeakMap<object, string>();

/** Folded text a template is found by: name, description, tags and channel id. Templates are constants, so it is kept. */
function haystackOf(tpl: StoreTemplate): string {
  let text = haystacks.get(tpl);
  if (text === undefined) {
    text = foldVietnamese([tpl.name, tpl.description, ...(tpl.tags || []), templateChannel(tpl)].join('\n'));
    haystacks.set(tpl, text);
  }
  return text;
}

/** Every word of the search is somewhere in the template ("tra loi tu dong" finds "Tự động trả lời…"). */
export function matchesTemplateSearch(tpl: StoreTemplate, words: readonly string[]): boolean {
  if (!words.length) return true;
  const text = haystackOf(tpl);
  return words.every(word => text.includes(word));
}

/** Templates of the chosen category and channel that match the search, in the store order. */
export function filterTemplates<T extends StoreTemplate>(list: readonly T[], filter: TemplateFilter): T[] {
  const words = templateSearchWords(filter.search);
  return list.filter(tpl =>
    (filter.category === 'all' || tpl.category === filter.category)
    && (filter.channel === 'all' || templateChannel(tpl) === filter.channel)
    && matchesTemplateSearch(tpl, words));
}

/** Templates per category ('all' = every category) for the chosen channel and search. */
export function countByCategory(list: readonly StoreTemplate[], filter: Omit<TemplateFilter, 'category'>): Record<string, number> {
  const counts: Record<string, number> = { all: 0 };
  for (const tpl of filterTemplates(list, { ...filter, category: 'all' })) {
    counts.all += 1;
    counts[tpl.category] = (counts[tpl.category] || 0) + 1;
  }
  return counts;
}
