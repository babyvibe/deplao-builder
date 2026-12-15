/**
 * The call window's MessagePort to the call media process, shared by the audio (CallAudio) and the video (CallVideo). Messages
 * carry a type in `t` ('a' audio, 'v' video, 'k' key frame request…); each side listens to its own. A new port (the page
 * reloaded, or main sent it again) replaces the old one.
 */
export class CallPortLink {
    private port: MessagePort | null = null;
    private closed = false;
    private readonly handlers = new Map<string, (message: any) => void>();
    private readonly attachListeners: Array<() => void> = [];

    get attached(): boolean {
        return this.port !== null;
    }

    on(type: string, handler: (message: any) => void): void {
        this.handlers.set(type, handler);
    }

    /** Runs whenever a new port is attached (sequence numbers start over). */
    onAttach(listener: () => void): void {
        this.attachListeners.push(listener);
    }

    attach(port: MessagePort): void {
        if (this.closed) {
            port.close();
            return;
        }
        this.port?.close();
        this.port = port;
        port.onmessage = (e) => {
            const m = e.data;
            if (m && typeof m.t === 'string') this.handlers.get(m.t)?.(m);
        };
        port.start();
        for (const listener of this.attachListeners) listener();
    }

    /** Copied, not transferred: the other end is a MessagePortMain in the call media process. False when nothing was sent. */
    post(message: unknown): boolean {
        const port = this.port;
        if (!port) return false;
        try {
            port.postMessage(message);
            return true;
        } catch {
            return false;
        }
    }

    close(): void {
        this.closed = true;
        this.port?.close();
        this.port = null;
    }
}
