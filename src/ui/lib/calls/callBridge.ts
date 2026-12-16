/**
 * What the Zalo call window's preload (electron/app/calls/callPreload.ts) exposes as window.deplaoCall, and the MessagePort it
 * hands over with window.postMessage (a port cannot cross contextBridge).
 */
import type { ZaloCallView } from '../../../shared/zalo/zaloCall';

export interface DeplaoCallBridge {
    ready(info: { rootPx: number }): void;
    onView(callback: (view: ZaloCallView) => void): () => void;
    /** Answer; a video call with our camera on (`camera`) or off. */
    accept(opts?: { camera?: boolean }): void;
    decline(): void;
    hangup(): void;
    setMuted(muted: boolean): void;
    /** Video calls: our camera on / off (also when it could not open). */
    setCamera(on: boolean): void;
    mediaReady(): void;
    mediaError(reason: string): void;
    log(line: string): void;
    /** Call recording: create the file on the Boss (before the first chunk). */
    recordingStart(info: { startedAt: number }): void;
    /** One MediaRecorder chunk (WebM/Opus, ~2 s). */
    recordingChunk(data: Uint8Array): void;
    /** No more chunks: main remuxes, saves the file and inserts the local message. */
    recordingStop(info: { durationMs: number }): void;
    close(): void;
}

export function callBridge(): DeplaoCallBridge | null {
    return ((window as unknown as { deplaoCall?: DeplaoCallBridge }).deplaoCall) ?? null;
}

/** The port to the call media process: sent again when the page reloads. */
export function onCallPort(callback: (port: MessagePort) => void): () => void {
    const listener = (event: MessageEvent) => {
        if (event.source !== window || !event.data?.deplaoCallPort) return;
        const port = event.ports?.[0];
        if (port) callback(port);
    };
    window.addEventListener('message', listener);
    return () => window.removeEventListener('message', listener);
}
