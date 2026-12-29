/**
 * EventHub: the ONLY public event source for Socket.IO, SSE, polling, webhook and plugins.
 *
 *  - Hooks EventBroadcaster.onBeforeSend (the same mechanism the workflow/relay uses). The callback only does
 *    `setImmediate` while "capture" is on → does not lengthen the message processing path.
 *  - Captures only when the API is ON AND someone uses events (a key with events/webhooks, a subscription,
 *    a socket/SSE/plugin listening). People who do not use the API: nothing is written.
 *  - Stores api_events for catch-up/polling (capped by row count + days), except ephemeral events.
 */
import { randomUUID } from 'crypto';
import { apiDb, apiTablesExist } from '../dbSchema';
import { getApiSettingBool, getApiSettingNumber } from '../settings';
import { accountAllowed } from '../auth/ApiAuth';
import type { Principal } from '../types';
import { eventInfo, typeMatches } from './catalog';
import { NormalizeHelpers, normalizeEvent, PartialEvent, SOURCE_CHANNELS } from './normalize';

export interface ApiEvent {
    id: string;
    seq: number;
    type: string;
    ts: number;
    account_id: string;
    channel: string;
    data: any;
}

export interface EventListener {
    /** Recipient, used to filter by the allowed accounts. null = internal (sees everything). */
    principal: Principal | null;
    types?: string[] | null;
    accountIds?: string[] | null;
    handler: (event: ApiEvent) => void;
}

export interface EventHubDeps {
    helpers: NormalizeHelpers;
    onBeforeSend: (channel: string, cb: (data: any) => void) => () => void;
    logError?: (msg: string) => void;
}

const MAX_EVENT_BYTES = 256 * 1024;
const PRUNE_EVERY_MS = 3600_000;
const CONSUMER_CHECK_MS = 30_000;

export function canReceive(listener: Pick<EventListener, 'principal' | 'types' | 'accountIds'>, event: ApiEvent): boolean {
    if (!typeMatches(listener.types || null, event.type)) return false;
    const p = listener.principal;
    if (event.account_id) {
        if (p && !accountAllowed(p, event.account_id)) return false;
        if (listener.accountIds && listener.accountIds.length && !listener.accountIds.includes(event.account_id)) return false;
    } else if (p && p.accountIds !== null) {
        // System-wide events (payments, plugins...) are only for keys that are not limited to accounts.
        return false;
    }
    return true;
}

function truncate(data: any): { data: any; truncated: boolean } {
    try {
        const json = JSON.stringify(data, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
        if (json.length <= MAX_EVENT_BYTES) return { data: JSON.parse(json), truncated: false };
        return { data: { truncated: true, size: json.length }, truncated: true };
    } catch {
        return { data: null, truncated: true };
    }
}

/** How long a message already published is not published again (internal events repeat it, see isRepeatedMessage). */
const MESSAGE_REPEAT_MS = 10 * 60_000;
const MESSAGE_REPEAT_KEEP = 5000;
const ONCE_PER_MESSAGE = new Set(['message.received', 'message.sent', 'comment.received', 'comment.sent']);

export class EventHub {
    private listeners = new Set<EventListener>();
    private unsubscribers: Array<() => void> = [];
    private bound = new Map<string, (data: any) => void>();
    private lastPrune = 0;
    private consumerCache: { at: number; value: boolean } | null = null;
    private memorySeq = 0;
    /** Messages published lately: "<account>:<thread>:<msg_id>" → when. */
    private recentMessages = new Map<string, number>();

    constructor(private readonly deps: EventHubDeps) {}

    /** Register (or re-register) the hook. Called at startup and after switching workspace (clearBeforeSendHooks). */
    hook(): void {
        for (const u of this.unsubscribers) { try { u(); } catch { /* ignore */ } }
        this.unsubscribers = [];
        for (const channel of SOURCE_CHANNELS) {
            let cb = this.bound.get(channel);
            if (!cb) {
                cb = (data: any) => this.ingest(channel, data);
                this.bound.set(channel, cb);
            }
            this.unsubscribers.push(this.deps.onBeforeSend(channel, cb));
        }
    }

    unhook(): void {
        for (const u of this.unsubscribers) { try { u(); } catch { /* ignore */ } }
        this.unsubscribers = [];
    }

    subscribe(listener: EventListener): () => void {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    }

    listenerCount(): number {
        return this.listeners.size;
    }

    invalidateConsumers(): void {
        this.consumerCache = null;
    }

    /** Whether anyone uses events (cheap, cached for 30 seconds, does not create tables). */
    isCapturing(): boolean {
        if (!getApiSettingBool('api_enabled')) return false;
        if (this.listeners.size > 0) return true;
        const now = Date.now();
        if (this.consumerCache && now - this.consumerCache.at < CONSUMER_CHECK_MS) return this.consumerCache.value;
        let value = false;
        try {
            if (apiTablesExist()) {
                const db = apiDb();
                const keys = db.queryOne<{ n: number }>(
                    `SELECT COUNT(*) AS n FROM api_keys WHERE revoked_at IS NULL
                       AND (scopes_json LIKE '%events:subscribe%' OR scopes_json LIKE '%"admin"%' OR scopes_json LIKE '%webhooks:manage%')`,
                );
                const subs = db.queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM webhook_subscriptions WHERE active = 1');
                value = Number(keys?.n) > 0 || Number(subs?.n) > 0;
            }
        } catch {
            value = false;
        }
        this.consumerCache = { at: now, value };
        return value;
    }

    /** Hook callback: must never throw, and must not do heavy synchronous work. */
    ingest(source: string, data: any): void {
        try {
            if (!this.isCapturing()) return;
            setImmediate(() => {
                this.process(source, data).catch(err => this.deps.logError?.(`[EventHub] ${source}: ${err?.message || err}`));
            });
        } catch (err: any) {
            this.deps.logError?.(`[EventHub] ingest ${source}: ${err?.message || err}`);
        }
    }

    async process(source: string, data: any): Promise<ApiEvent[]> {
        const partials = await normalizeEvent(source, data, this.deps.helpers);
        return partials.filter(p => !this.isRepeatedMessage(p)).map(p => this.publish(p));
    }

    /**
     * The app re-emits a message it already announced so the UI can refresh it: Telegram when a replay merges attachments
     * (a mention, a link preview), its own sends when the server echo arrives. For webhooks and apps that is the same
     * message.received / message.sent again, which made bots answer twice: each message id is published once.
     */
    private isRepeatedMessage(partial: PartialEvent): boolean {
        if (!ONCE_PER_MESSAGE.has(partial.type)) return false;
        const message = partial.data?.message;
        if (!message?.msg_id) return false;
        const key = `${partial.account_id || ''}:${message.thread_id || ''}:${message.msg_id}`;
        const now = Date.now();
        const seen = this.recentMessages.get(key);
        if (seen !== undefined && now - seen < MESSAGE_REPEAT_MS) return true;
        this.recentMessages.delete(key);
        this.recentMessages.set(key, now);
        if (this.recentMessages.size > MESSAGE_REPEAT_KEEP) {
            for (const [k, at] of this.recentMessages) {
                if (this.recentMessages.size <= MESSAGE_REPEAT_KEEP && now - at < MESSAGE_REPEAT_MS) break;
                this.recentMessages.delete(k);
            }
        }
        return false;
    }

    /** Emit a normalized event (used for plugins, webhook pings, tests). */
    publish(partial: PartialEvent): ApiEvent {
        const info = eventInfo(partial.type);
        const { data, truncated } = truncate(partial.data);
        const event: ApiEvent = {
            id: `evt_${randomUUID().replace(/-/g, '').slice(0, 24)}`,
            seq: 0,
            type: partial.type,
            ts: Date.now(),
            account_id: partial.account_id || '',
            channel: partial.channel || '',
            data: truncated ? { ...data, truncated: true } : data,
        };
        if (!info?.ephemeral) {
            event.seq = this.persist(event);
        } else {
            event.seq = 0;
        }
        for (const l of Array.from(this.listeners)) {
            try {
                if (canReceive(l, event)) l.handler(event);
            } catch (err: any) {
                this.deps.logError?.(`[EventHub] listener error: ${err?.message || err}`);
            }
        }
        this.maybePrune();
        return event;
    }

    private persist(event: ApiEvent): number {
        try {
            const { seq, ...rest } = event;
            return apiDb().runInsert(
                'INSERT INTO api_events (event_id, type, account_id, channel, payload_json, created_at) VALUES (?,?,?,?,?,?)',
                [event.id, event.type, event.account_id, event.channel, JSON.stringify(rest), event.ts],
            );
        } catch (err: any) {
            this.deps.logError?.(`[EventHub] persist: ${err?.message || err}`);
            return ++this.memorySeq;
        }
    }

    /** Events after `since` (seq) that the listener is allowed to receive. */
    replay(since: number, filter: Pick<EventListener, 'principal' | 'types' | 'accountIds'>, limit = 500): ApiEvent[] {
        if (!apiTablesExist()) return [];
        const lim = Math.min(Math.max(1, limit), 5000);
        const out: ApiEvent[] = [];
        let cursor = Math.max(0, Number(since) || 0);
        // Read in batches so that permission filtering still returns a full `limit` (max 20 batches per call).
        for (let round = 0; round < 20 && out.length < lim; round++) {
            const rows = apiDb().query<{ seq: number; payload_json: string }>(
                'SELECT seq, payload_json FROM api_events WHERE seq > ? ORDER BY seq ASC LIMIT ?',
                [cursor, 500],
            );
            if (rows.length === 0) break;
            for (const r of rows) {
                cursor = Number(r.seq);
                let ev: ApiEvent;
                try { ev = { ...JSON.parse(r.payload_json), seq: Number(r.seq) }; } catch { continue; }
                if (canReceive(filter, ev)) out.push(ev);
                if (out.length >= lim) break;
            }
        }
        return out;
    }

    latestSeq(): number {
        if (!apiTablesExist()) return 0;
        try {
            return Number(apiDb().queryOne<{ s: number }>('SELECT MAX(seq) AS s FROM api_events')?.s) || 0;
        } catch {
            return 0;
        }
    }

    private maybePrune(now = Date.now()): void {
        if (now - this.lastPrune < PRUNE_EVERY_MS) return;
        this.lastPrune = now;
        try {
            const db = apiDb();
            const days = Math.max(1, getApiSettingNumber('api_events_days') || 7);
            const max = Math.max(1000, getApiSettingNumber('api_events_max') || 50_000);
            db.run('DELETE FROM api_events WHERE created_at < ?', [now - days * 86_400_000]);
            const latest = this.latestSeq();
            if (latest > max) db.run('DELETE FROM api_events WHERE seq <= ?', [latest - max]);
        } catch { /* ignore */ }
    }
}
