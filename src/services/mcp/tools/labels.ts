/**
 * labels.ts: labels of an account for list_labels and the `label` filter of list_conversations.
 *
 * Two kinds exist side by side: Deplao labels (local, listLabels, id "12") and Zalo labels (kept on the Zalo server, shared
 * with the phone, listZaloLabels, id "zalo:5"). Calls: listLabels, listZaloLabels, listLabelConversations.
 */
import { foldSearchText } from '../../../shared/chat/searchFold';
import type { McpToolContext } from './defineTool';
import { api, bestEffort, failureCode } from './support';

export interface DeplaoLabel {
    id: number;
    name: string;
    color: string;
    emoji: string;
    shortcut: string | null;
}

export interface ZaloLabel {
    id: number;
    name: string;
    color: string;
    emoji: string;
    /** Conversations of the label: user ids, group ids with a "g" in front. */
    conversations: string[];
}

function isSwitchedOff(flag: unknown): boolean {
    return flag === false || flag === 0 || flag === '0';
}

export function mapDeplaoLabels(raw: unknown): DeplaoLabel[] {
    if (!Array.isArray(raw)) return [];
    return raw
        // A label switched off in Deplao is hidden in the app too (the routes say false, a raw database row says 0).
        .filter(row => row && !isSwitchedOff(row.is_active) && Number.isFinite(Number(row.id)) && String(row.name || '').trim())
        .map(row => ({
            id: Number(row.id),
            name: String(row.name),
            color: String(row.color || ''),
            emoji: String(row.emoji || ''),
            shortcut: row.shortcut ? String(row.shortcut) : null,
        }));
}

/** listZaloLabels answers `{ labelData: [...], version }` (zca-js), or a plain list, or nothing for other channels. */
export function mapZaloLabels(raw: unknown): ZaloLabel[] {
    const list: any[] = Array.isArray(raw) ? raw : Array.isArray((raw as any)?.labelData) ? (raw as any).labelData : [];
    return list
        .filter(row => row && Number.isFinite(Number(row.id)) && String(row.text ?? row.name ?? '').trim())
        .map(row => ({
            id: Number(row.id),
            name: String(row.text ?? row.name),
            color: String(row.color || ''),
            emoji: String(row.emoji || ''),
            conversations: Array.isArray(row.conversations) ? row.conversations.map(String) : [],
        }));
}

export interface AccountLabels {
    deplao: DeplaoLabel[];
    zalo: ZaloLabel[];
    /** Why the Zalo labels are missing, when they are. */
    zaloNote?: string;
}

/** The labels of one account. An error of the Deplao labels is the caller's; the Zalo labels are optional. */
export async function loadLabels(ctx: McpToolContext, accountId: string, withZalo: boolean): Promise<AccountLabels> {
    const deplao = mapDeplaoLabels(await api(ctx, 'listLabels', { params: { accountId } }));
    if (!withZalo) return { deplao, zalo: [] };
    let zaloNote: string | undefined;
    const zalo = await bestEffort(ctx, api(ctx, 'listZaloLabels', { params: { accountId } }).catch(err => {
        const code = failureCode(err);
        zaloNote = code === 'ACCOUNT_OFFLINE'
            ? 'Zalo labels are not shown because the account is offline.'
            : `Zalo labels could not be read (${code}).`;
        return [];
    }));
    return { deplao, zalo: mapZaloLabels(zalo), ...(zaloNote ? { zaloNote } : {}) };
}

export interface LabelMatches {
    deplao: DeplaoLabel[];
    zalo: ZaloLabel[];
}

/**
 * Labels that a name or an id points to. "12" is a Deplao label id, "zalo:5" a Zalo label id, anything else is a name
 * (accents and case do not matter; a Deplao and a Zalo label of the same name both match).
 */
export function matchLabels(query: string, deplao: readonly DeplaoLabel[], zalo: readonly ZaloLabel[]): LabelMatches {
    const raw = String(query || '').trim();
    const zaloId = /^zalo:(\d+)$/i.exec(raw);
    if (zaloId) return { deplao: [], zalo: zalo.filter(label => String(label.id) === zaloId[1]) };
    if (/^\d+$/.test(raw)) {
        const byId = deplao.filter(label => String(label.id) === raw);
        if (byId.length > 0) return { deplao: byId, zalo: [] };
    }
    const key = foldSearchText(raw);
    if (!key) return { deplao: [], zalo: [] };
    return {
        deplao: deplao.filter(label => foldSearchText(label.name) === key),
        zalo: zalo.filter(label => foldSearchText(label.name) === key),
    };
}

/** The ids of the label in tool output: "12" or "zalo:5". */
export const deplaoLabelId = (label: DeplaoLabel): string => String(label.id);
export const zaloLabelId = (label: ZaloLabel): string => `zalo:${label.id}`;

/** The most conversation ids passed to listConversations at once (db:getContactsFiltered takes 200). */
export const LABEL_THREAD_CAP = 200;

export interface LabelThreads {
    ids: string[];
    /** All conversations that carry the label; more than ids.length when the list was cut. */
    total: number;
}

/** Conversations of the matched labels in one account (Deplao: listLabelConversations, Zalo: the label's own list). */
export async function threadsOfLabels(ctx: McpToolContext, accountId: string, matches: LabelMatches): Promise<LabelThreads> {
    const all = new Set<string>();
    for (const label of matches.deplao) {
        const rows = await api<any[]>(ctx, 'listLabelConversations', { params: { accountId, labelId: label.id } });
        for (const row of Array.isArray(rows) ? rows : []) {
            if (row && row.thread_id !== undefined && row.thread_id !== null) all.add(String(row.thread_id));
        }
    }
    for (const label of matches.zalo) {
        for (const key of label.conversations) all.add(key.startsWith('g') ? key.slice(1) : key);
    }
    const list = Array.from(all);
    return { ids: list.slice(0, LABEL_THREAD_CAP), total: list.length };
}
