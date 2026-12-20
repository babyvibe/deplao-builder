/**
 * A Zalo 1-1 call as the call window shows it (main → call window). Shared by main and renderer: no Node, no DOM.
 *
 * Phases: outgoing `starting` (microphone) → `calling` → `ringing` (the peer's phone rings) → `connecting` → `connected`;
 * incoming `incoming` → `connecting` (accepted) → `connected`; both end in `ended` with an end reason.
 */

export type ZaloCallPhase = 'starting' | 'calling' | 'ringing' | 'incoming' | 'connecting' | 'connected' | 'ended';

export type ZaloCallEndReason =
    /** We ended it (or cancelled before the peer answered). */
    | 'hangup'
    /** The peer ended a connected call, or cancelled while we were connecting. */
    | 'peer_hangup'
    /** We declined an incoming call. */
    | 'declined'
    /** The peer declined our call. */
    | 'peer_declined'
    /** The peer's phone answered that it cannot take the call. */
    | 'peer_unavailable'
    | 'busy'
    /** Our call rang for 45 s without an answer. */
    | 'no_answer'
    /** Our call never reached the peer's phone (no ring_ring). */
    | 'unreachable'
    /** An incoming call that stopped ringing before we answered. */
    | 'missed'
    /** Answered on another device of the same account. */
    | 'answered_elsewhere'
    /** No Zalo call relay answered over UDP. */
    | 'relay_failed'
    /** Zalo refused to set up the call (requestcall). */
    | 'call_refused'
    /** Zalo refused to ring the peer (request). */
    | 'request_refused'
    /** Media could not start or broke. */
    | 'media_failed'
    | 'mic_error'
    | 'account_offline'
    | 'failed';

/**
 * Why Zalo gave no call (`call_refused`, or `request_refused` for the `host_*` ones), for the end text and diagnostics:
 * - `zalo_error`: Zalo answered with an error or a non-zero status (`errorCode` holds it);
 * - `no_relay`: Zalo answered without call servers or session, so it opens no call now;
 * - `no_response`: the request got no answer from Zalo (network, timeout);
 * - `host_offline`: employee machine, the account's Zalo session is offline on the Boss machine;
 * - `host_unreachable`: employee machine, the Boss machine did not answer;
 * - `host_refused`: employee machine, the Boss machine refused the request (access, old version).
 */
export type ZaloCallRefusal = 'zalo_error' | 'no_relay' | 'no_response' | 'host_offline' | 'host_unreachable' | 'host_refused';

/**
 * The first name worth showing for the call peer. Deplao keeps placeholder contact rows whose name is just the Zalo id
 * (an employee machine's own database is full of them), and the chat header falls back to the id: neither is a name.
 */
export function callPeerName(peerId: string, ...names: Array<string | null | undefined>): string {
    const id = String(peerId || '').trim();
    for (const name of names) {
        const text = String(name ?? '').trim();
        if (text && text !== id) return text;
    }
    return '';
}

export interface ZaloCallView {
    callId: number;
    /** The Deplao account (Zalo id) the call goes through, and its name. */
    zaloId: string;
    accountName: string;
    peerId: string;
    peerName: string;
    peerAvatar: string;
    role: 'caller' | 'callee';
    video: boolean;
    phase: ZaloCallPhase;
    muted: boolean;
    peerMuted: boolean;
    /** Video call: our camera should be on (the call window opens it; it reports a failure by turning this off). */
    cameraOn: boolean;
    /** Video call: the peer said its camera is off. */
    peerCameraOff: boolean;
    /** Epoch ms when media started. */
    connectedAt: number | null;
    endReason: ZaloCallEndReason | null;
    /** Zalo's error code when it refused the call. */
    errorCode: string | null;
    /** Why the call could not start (see ZaloCallRefusal). */
    refusal?: ZaloCallRefusal | null;
    /** The call window should hold the microphone open (outgoing from the start, incoming once accepted). */
    micWanted: boolean;
    /** Settings → Cuộc gọi: what the call window does about recording (main fills this in, optional for old rows). */
    recording?: import('./zaloCallRecording').ZaloCallRecordingViewSettings;
    /** Incoming ringtone chosen in Settings → Cuộc gọi (built-in pattern or a custom file on this machine). */
    ringtone?: import('./zaloCallSettings').ZaloCallRingtoneView;
}

/** The reasons that mean the other side (or Zalo) ended the call, not us: the window stays open a little longer. */
export const ZALO_CALL_ENDED_BY_US: ReadonlySet<ZaloCallEndReason> = new Set<ZaloCallEndReason>(['hangup', 'declined']);
