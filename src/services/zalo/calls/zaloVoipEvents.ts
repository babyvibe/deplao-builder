/**
 * Call events of Zalo: items with `act_type: "voip"` that zca-js ignores, read straight from the zca-js websocket like the
 * "syncmsgmb" control (mobileSync/zcaMobileSync.ts). Zalo PC takes them from the controls of WS cmd 601
 * (`data.controls[].content`); cmd 602 (`data.actions[]`, the typing channel) is read too in case a call action comes there.
 *
 * `act`: request (a call comes in), ring_ring, answer, end_call, cancel, reject, busy, mute_audio, onoff_camera (zcall-web
 * `background.js` / `call.js`). The data of `request` holds the call's session key: never log it, only its shape.
 */
import Logger from '../../../utils/Logger';
import { decodeWsEventData } from '../mobileSync/zcaMobileSync';

const CMD_CONTROL = 601;
const CMD_ACTION = 602;
const VOIP_ACT_TYPE = 'voip';
/** An event older than this (its `ts`) is a replay, e.g. after a reconnect: a call that rang long ago must not ring again. */
export const VOIP_EVENT_MAX_AGE_MS = 120_000;
const DEDUPE_KEEP = 200;

export interface ZaloVoipEvent {
    act: string;
    data: Record<string, any>;
    /** Where it came from: cmd 601 controls or cmd 602 actions. */
    via?: 'control' | 'action';
}

/** One control (cmd 601) or action (cmd 602) of a websocket frame. */
export interface WsEventItem {
    via: 'control' | 'action';
    actType: string;
    act: string;
    data: unknown;
}

/** What the diagnostics keep of a websocket frame: header, size and the names of its controls / actions. Never data. */
export interface WsFrameNote {
    version: number;
    cmd: number;
    subCmd: number;
    len: number;
    acts?: string[];
}

/** Version, command and sub-command of a zca-js websocket frame (4-byte header). */
export function wsFrameHeader(frame: unknown): { version: number; cmd: number; subCmd: number } | null {
    if (!Buffer.isBuffer(frame) || frame.length < 4) return null;
    return { version: frame[0], cmd: frame.readUInt16LE(1), subCmd: frame[3] };
}

/** The controls (cmd 601) or actions (cmd 602) of one frame, version 1 / sub-command 0; any other frame → []. */
export function decodeEventItems(frame: Buffer, cipherKey: string | null | undefined): WsEventItem[] {
    const h = wsFrameHeader(frame);
    if (!h || frame.length < 5 || h.version !== 1 || h.subCmd !== 0) return [];
    if (h.cmd !== CMD_CONTROL && h.cmd !== CMD_ACTION) return [];
    const text = frame.subarray(4).toString('utf8');
    if (!text || !text.includes('"data"')) return [];
    const decoded = decodeWsEventData(JSON.parse(text), cipherKey);
    const via = h.cmd === CMD_CONTROL ? 'control' : 'action';
    const key = via === 'control' ? 'controls' : 'actions';
    const list: unknown = decoded?.data?.[key] || decoded?.[key];
    const items: WsEventItem[] = [];
    for (const raw of Array.isArray(list) ? list : []) {
        const c = raw?.content && typeof raw.content === 'object' ? raw.content : raw;
        if (!c || typeof c.act_type !== 'string') continue;
        items.push({ via, actType: c.act_type, act: typeof c.act === 'string' ? c.act : '', data: c.data });
    }
    return items;
}

/** Event data: an object as is, JSON text parsed, or `"a":1,"b":2` without braces (Zalo's typing data); else {}. */
export function parseEventData(data: unknown): Record<string, any> {
    if (data && typeof data === 'object' && !Array.isArray(data)) return data as Record<string, any>;
    if (typeof data !== 'string' || !data.trim()) return {};
    for (const text of [data, `{${data}}`]) {
        try {
            const v = JSON.parse(text);
            if (v && typeof v === 'object' && !Array.isArray(v)) return v;
        } catch { /* try the next form */ }
    }
    return {};
}

/** The voip events of one websocket frame; other frames → []. */
export function extractVoipEvents(frame: Buffer, cipherKey: string | null | undefined): ZaloVoipEvent[] {
    if (!Buffer.isBuffer(frame)) return [];
    return decodeEventItems(frame, cipherKey)
        .filter((item) => item.actType === VOIP_ACT_TYPE && item.act)
        .map((item) => ({ act: item.act, data: parseEventData(item.data), via: item.via }));
}

/** The call id of an event (`callId`, or `id` for some acts). */
export const voipCallIdOf = (event: ZaloVoipEvent): string => String(event.data.callId ?? event.data.id ?? '');

/** `ts` of an event in ms (Zalo sends ms; a value in seconds is converted). 0 when missing. */
export function voipEventTsMs(event: ZaloVoipEvent): number {
    const ts = Number(event.data.ts) || 0;
    return ts > 0 && ts < 1e12 ? ts * 1000 : ts;
}

export type VoipEventVerdict = 'ok' | 'stale' | 'repeat';

/** Drops repeated events (same act, call and time) and replays older than VOIP_EVENT_MAX_AGE_MS. */
export class VoipEventFilter {
    private seen: string[] = [];
    private seenSet = new Set<string>();

    constructor(private readonly now: () => number = Date.now) {}

    check(event: ZaloVoipEvent): VoipEventVerdict {
        const ts = voipEventTsMs(event);
        if (ts && Math.abs(this.now() - ts) > VOIP_EVENT_MAX_AGE_MS) return 'stale';
        const key = `${event.act}:${voipCallIdOf(event)}:${ts}`;
        if (this.seenSet.has(key)) return 'repeat';
        this.seenSet.add(key);
        this.seen.push(key);
        if (this.seen.length > DEDUPE_KEEP) this.seenSet.delete(this.seen.shift()!);
        return 'ok';
    }

    accept(event: ZaloVoipEvent): boolean {
        return this.check(event) === 'ok';
    }
}

/**
 * The shape of an event for logs: act, call id, status, call type, age and field names. No other value is copied, so the
 * session key (`session`, `params.sessId`, `zrtc_config.srtpKey`) never reaches a log.
 */
export function describeVoipEvent(event: ZaloVoipEvent, now: number = Date.now()): Record<string, unknown> {
    const d = event.data;
    const params = typeof d.params === 'string' ? parseEventData(d.params) : (d.params && typeof d.params === 'object' ? d.params : {});
    const extend = typeof params.extendData === 'string' ? parseEventData(params.extendData) : (params.extendData || {});
    const rawTs = Number(d.ts) || 0;
    const ts = voipEventTsMs(event);
    return {
        act: event.act,
        ...(event.via ? { via: event.via } : {}),
        callId: voipCallIdOf(event),
        ...(d.status !== undefined ? { status: d.status } : {}),
        ...(extend.callType !== undefined ? { callType: extend.callType } : {}),
        ...(ts ? { ageMs: now - ts } : {}),
        ...(ts && ts !== rawTs ? { tsInSeconds: true } : {}),
        keys: Object.keys(d).sort().join(','),
        ...(Object.keys(params).length ? { paramKeys: Object.keys(params).sort().join(',') } : {}),
        hasSession: Boolean(d.session || params.sessId),
        hasRelay: Boolean(d.rtpAddress),
    };
}

/**
 * Attach an extra listener to the current websocket of `api.listener` (re-attached after every `connected`). Only cmd 601 /
 * 602 frames are decoded; `onFrame` (diagnostics) gets a note of every frame. Returns the unsubscribe function.
 */
export function attachVoipEventListener(
    api: any,
    onEvent: (event: ZaloVoipEvent) => void,
    onFrame?: (note: WsFrameNote) => void,
): () => void {
    const listener = api?.listener;
    if (!listener || typeof listener.on !== 'function') return () => {};

    let boundWs: any = null;
    const onData = (data: any) => {
        const h = wsFrameHeader(data);
        if (!h) return;
        let items: WsEventItem[] | undefined;
        // Check the header before decoding so that normal messages cost nothing.
        if (h.version === 1 && h.subCmd === 0 && (h.cmd === CMD_CONTROL || h.cmd === CMD_ACTION)) {
            try {
                items = decodeEventItems(data, listener.cipherKey);
                for (const item of items) {
                    if (item.actType === VOIP_ACT_TYPE && item.act) onEvent({ act: item.act, data: parseEventData(item.data), via: item.via });
                }
            } catch (err: any) {
                Logger.warn(`[ZaloCall] Không đọc được sự kiện (cmd ${h.cmd}): ${err?.message}`);
            }
        }
        if (onFrame) {
            try {
                onFrame({ ...h, len: data.length, ...(items ? { acts: items.map((i) => `${i.actType}:${i.act}`) } : {}) });
            } catch { /* diagnostics only */ }
        }
    };
    const bind = () => {
        const ws = listener.ws;
        if (!ws || ws === boundWs || typeof ws.on !== 'function') return;
        if (boundWs) boundWs.off?.('message', onData);
        boundWs = ws;
        ws.on('message', onData);
    };

    listener.on('connected', bind);
    bind();
    return () => {
        listener.off?.('connected', bind);
        boundWs?.off?.('message', onData);
        boundWs = null;
    };
}
