/**
 * Runs one CallMediaSession on a UDP socket: sends what the session returns, feeds it the datagrams, ticks it at its next
 * deadline. Lives in the call media process (callMediaWorker.ts); tests drive it against fake relays on loopback.
 */
import * as dgram from 'dgram';
import {
    CallMediaSession, type CallMediaEvent, type CallMediaPacket, type CallMediaParams, type CallMediaStats,
} from './callMediaSession';

export interface CallMediaPreparedResult {
    best: { server: string; rttMs: number; publicAddr: string | null } | null;
    answered: number;
    refused: number;
}

export interface CallMediaRunnerHooks {
    /** Decrypted Opus of the peer. */
    onAudio(payload: Buffer, seq: number): void;
    /** A whole H.264 frame of the peer (Annex-B). */
    onVideo(frame: { key: boolean; ts: number; data: Buffer }): void;
    /** Our encoder must send a key frame (the peer asked, or our video starts). */
    onKeyFrame(why: string): void;
    /** The first audio of the peer arrived through `server`. */
    onPeerMedia(server: string): void;
    /** A line for the call log (never key material). */
    onDiag(line: string): void;
}

export interface CallMediaRunnerOptions {
    /** Tests talk to fake relays on loopback. */
    allowLocal?: boolean;
    /** Monotonic ms. */
    now?: () => number;
    createSocket?: () => dgram.Socket;
}

const STOP_FLUSH_MS = 300;

export class CallMediaRunner {
    private socket: dgram.Socket | null = null;
    private session: CallMediaSession | null = null;
    private timer: NodeJS.Timeout | null = null;
    private preparedWaiter: ((r: CallMediaPreparedResult) => void) | null = null;
    private inFlight = 0;
    private drained: (() => void) | null = null;
    private closed = false;
    private readonly now: () => number;

    constructor(private readonly hooks: CallMediaRunnerHooks, private readonly opts: CallMediaRunnerOptions = {}) {
        this.now = opts.now ?? (() => performance.now());
    }

    /** Open the socket, InitZRTP to the relays and wait for the choice (at most ~3 s). */
    async prepare(params: CallMediaParams): Promise<CallMediaPreparedResult> {
        if (this.closed) throw new Error('media stopped');
        if (this.session) throw new Error('already prepared');
        const session = new CallMediaSession(params, { now: this.now(), allowLocal: this.opts.allowLocal });
        this.session = session;
        await this.openSocket();
        const prepared = new Promise<CallMediaPreparedResult>((resolve) => {
            this.preparedWaiter = resolve;
        });
        this.send(session.prepare(this.now()));
        this.schedule();
        return prepared;
    }

    /** Start media on `server` (the peer's choice) or the best relay. Returns the relay kept. */
    start(server: string | null): string {
        const session = this.session;
        if (!session || this.closed) throw new Error('not prepared');
        const { server: kept, out } = session.start(server, this.now());
        this.send(out);
        this.schedule();
        return kept;
    }

    sendAudio(opus: Buffer): void {
        const pkt = this.session?.sendAudio(opus);
        if (pkt) this.send([pkt]);
    }

    /** One encoded frame of our camera; a big one is paced out by the session's timer. */
    sendVideo(key: boolean, annexB: Buffer): void {
        const session = this.session;
        if (!session || this.closed) return;
        const { out, events } = session.sendVideo(key, annexB, this.now());
        this.send(out);
        this.handle(events);
        this.schedule();
    }

    /** The call window could not decode the peer's picture: ask the peer for a key frame. */
    requestKeyFrame(): void {
        const session = this.session;
        if (!session || this.closed) return;
        this.send(session.requestKeyFrame(this.now()));
    }

    stats(): CallMediaStats | null {
        return this.session ? { ...this.session.stats } : null;
    }

    /** EndCall to the relay(s), wait a moment for the datagrams to leave, close the socket. */
    async stop(): Promise<CallMediaStats | null> {
        if (this.closed) return this.stats();
        this.closed = true;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.resolvePrepared({ best: null, answered: 0, refused: 0 });
        if (this.session) this.send(this.session.stop());
        await this.flush(STOP_FLUSH_MS);
        try {
            this.socket?.close();
        } catch { /* already closed */ }
        this.socket = null;
        return this.stats();
    }

    private openSocket(): Promise<void> {
        const socket = this.opts.createSocket ? this.opts.createSocket() : dgram.createSocket({ type: 'udp4' });
        this.socket = socket;
        socket.on('message', (msg, rinfo) => this.onDatagram(msg, `${rinfo.address}:${rinfo.port}`));
        // Windows reports an ICMP "port unreachable" as a socket error: note it, keep the call going
        socket.on('error', (err) => this.hooks.onDiag(`udp: ${err?.message || err}`));
        return new Promise((resolve, reject) => {
            const onError = (err: Error) => {
                socket.off('listening', onListening);
                reject(err);
            };
            const onListening = () => {
                socket.off('error', onError);
                resolve();
            };
            socket.once('error', onError);
            socket.once('listening', onListening);
            socket.bind(0);
        });
    }

    private send(packets: CallMediaPacket[]): void {
        const socket = this.socket;
        if (!socket) return;
        for (const p of packets) {
            this.inFlight++;
            try {
                socket.send(p.data, p.to.port, p.to.host, () => this.sent());
            } catch {
                this.sent();
            }
        }
    }

    private sent(): void {
        this.inFlight = Math.max(0, this.inFlight - 1);
        if (this.inFlight === 0 && this.drained) {
            const done = this.drained;
            this.drained = null;
            done();
        }
    }

    private flush(maxMs: number): Promise<void> {
        if (this.inFlight === 0) return Promise.resolve();
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                this.drained = null;
                resolve();
            }, maxMs);
            this.drained = () => {
                clearTimeout(timer);
                resolve();
            };
        });
    }

    private onDatagram(msg: Buffer, from: string): void {
        const session = this.session;
        if (!session || this.closed) return;
        const { out, events } = session.onPacket(from, msg, this.now());
        this.send(out);
        this.handle(events);
        this.schedule();
    }

    private tick(): void {
        this.timer = null;
        const session = this.session;
        if (!session || this.closed) return;
        const { out, events } = session.tick(this.now());
        this.send(out);
        this.handle(events);
        this.schedule();
    }

    private schedule(): void {
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        const deadline = this.session?.nextDeadline();
        if (deadline === null || deadline === undefined || this.closed) return;
        this.timer = setTimeout(() => this.tick(), Math.max(0, Math.ceil(deadline - this.now())));
    }

    private resolvePrepared(r: CallMediaPreparedResult): void {
        const waiter = this.preparedWaiter;
        this.preparedWaiter = null;
        waiter?.(r);
    }

    private handle(events: CallMediaEvent[]): void {
        for (const e of events) {
            if (e.type === 'prepared') this.resolvePrepared({ best: e.best, answered: e.answered, refused: e.refused });
            else if (e.type === 'audio') this.hooks.onAudio(e.payload, e.seq);
            else if (e.type === 'video') this.hooks.onVideo({ key: e.key, ts: e.ts, data: e.data });
            else if (e.type === 'keyFrame') this.hooks.onKeyFrame(e.why);
            else if (e.type === 'peerMedia') this.hooks.onPeerMedia(e.server);
            else if (e.type === 'diag') this.hooks.onDiag(e.line);
        }
    }
}
