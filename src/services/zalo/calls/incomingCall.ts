/**
 * Should a `request` voip event ring in Deplao? Zalo also sends the caller's own sessions its `request` (and `cancel`), so an
 * echo of our own call must not ring as an incoming one: it carries our call id, our Zalo id as `uidN` (the sender: zcall-web
 * call.js takes `uidN` as the caller) or our media uid (`fromId` of our requestcall) as `uidFrom`. Zalo PC also drops
 * controls older than 60 s.
 */

export const INCOMING_MAX_AGE_MS = 60_000;

/** Which rule says "do not ring" (booleans only: logged without any id). */
export interface IncomingVerdict {
    ownCall: boolean;
    fromSelf: boolean;
    ownMediaUid: boolean;
    old: boolean;
    busy: boolean;
    probing: boolean;
}

export function incomingVerdict(input: {
    /** The Deplao account (its own Zalo id). */
    zaloId: string;
    data: Record<string, any>;
    ageMs: number;
    ownCallIds: ReadonlySet<string>;
    ownMediaUid?: string;
    busy: boolean;
    probing: boolean;
}): IncomingVerdict {
    const d = input.data || {};
    const callId = String(d.callId ?? d.id ?? '');
    return {
        ownCall: Boolean(callId) && input.ownCallIds.has(callId),
        fromSelf: String(d.uidN ?? '') === input.zaloId,
        ownMediaUid: Boolean(input.ownMediaUid) && String(d.uidFrom ?? '') === input.ownMediaUid,
        old: input.ageMs > INCOMING_MAX_AGE_MS,
        busy: input.busy,
        probing: input.probing,
    };
}

export const shouldRing = (v: IncomingVerdict): boolean => !Object.values(v).some(Boolean);
