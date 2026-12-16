/**
 * Zalo call recordings (Deplao feature): settings, the local message shape and transcript records. Shared by main and
 * renderer: no Node, no DOM.
 *
 * A recording is a local system message (`msg_type` = CALL_RECORDING_MSG_TYPE) written by the Boss when a call ends:
 * the audio file lives under media/<account>/calls/, the row is never sent to Zalo, and the conversation shows it
 * with the note that only this app can see it.
 */

/** `msg_type` of a call recording row (local, never sent to Zalo). */
export const CALL_RECORDING_MSG_TYPE = 'call.recording';

/** Prefix of the local row id (`callrec_<callId>_<timestamp>`). */
export const CALL_RECORDING_MSG_PREFIX = 'callrec_';

/** What a call window gets at call start (Settings → Hội thoại → Cuộc gọi). */
export interface ZaloCallRecordingSettings {
    /** Start recording by itself when a call connects (default off). */
    autoRecord: boolean;
    /** Send the notice text to the peer when the recording starts (default off). */
    noticeEnabled: boolean;
    /** The notice sent to the peer (the user can edit it). */
    noticeText: string;
    /** Transcribe a new call recording automatically (default off). */
    autoTranscribe: boolean;
}

export const ZALO_CALL_RECORDING_NOTICE_DEFAULT = 'Cuộc gọi này sẽ được ghi âm.';

export const DEFAULT_ZALO_CALL_RECORDING_SETTINGS: ZaloCallRecordingSettings = {
    autoRecord: false,
    noticeEnabled: false,
    noticeText: '',
    autoTranscribe: false,
};

/** Recording settings as passed to the call window inside ZaloCallView. */
export interface ZaloCallRecordingViewSettings {
    auto: boolean;
    noticeEnabled: boolean;
    noticeText: string;
    autoTranscribe: boolean;
}

/** JSON content of a call recording message row. */
export interface ZaloCallRecordingContent {
    v: 1;
    callId: number;
    role: 'caller' | 'callee';
    video: boolean;
    /** Call duration (connected time), seconds. */
    durationSec: number;
    /** Epoch ms when the recording started. */
    startedAt: number;
    /** Epoch ms of the end of the call (the timestamp of the message row). */
    endedAt: number;
    peerId: string;
}

/** What the call window reports when its recorder stops. */
export interface ZaloCallRecordingStopInfo {
    durationMs: number;
    startedAt: number;
}

/** One saved transcript of a message (voice message or call recording). */
export interface MessageTranscript {
    text: string;
    status: 'pending' | 'done' | 'error';
    error?: string;
    updatedAt?: number;
}

/** `event:messageTranscript`: a transcript was stored or failed on the machine that ran the AI. */
export interface MessageTranscriptEvent {
    zaloId: string;
    threadId: string;
    msgId: string;
    transcript: MessageTranscript;
}
