/**
 * The call media process: an Electron utilityProcess, one per call. The UDP socket and the relay / SRTP timers of a Zalo 1-1
 * call run here, so a busy main thread never delays a voice or video packet. Main (CallMediaHost.ts) sends control messages
 * through parentPort; the call window sends and receives Opus and H.264 frames through its own MessagePort, without a hop
 * through main.
 *
 * From main: { id, op: 'prepare', params } | { id, op: 'start', server } | { id, op: 'stop' } | { id, op: 'stats' }, and
 * { op: 'port' } carrying the window's port. Replies { id, ok, ... } or { id, ok: false, error }; events
 * { event: 'peerMedia', server } and { event: 'diag', line }.
 * Window port, in: { t: 'a', d } one Opus frame; { t: 'v', k, d } one H.264 frame of our camera (k = key frame); { t: 'pli' }
 * the window could not decode the peer's picture (ask the peer for a key frame).
 * Out: { t: 'a', d, seq } the peer's Opus; { t: 'v', k, ts, d } a whole frame of the peer; { t: 'k', why } send a key frame.
 *
 * Imports only files of this folder (package.json unpacks the folder from app.asar).
 */
import { CallMediaRunner } from './callMediaRunner';

interface WindowPort {
    postMessage(message: unknown): void;
    on(event: 'message', listener: (e: { data: any }) => void): void;
    start(): void;
    close(): void;
}

const parentPort: any = (process as any).parentPort;
let windowPort: WindowPort | null = null;

const post = (message: unknown): void => {
    try {
        parentPort?.postMessage(message);
    } catch { /* main went away */ }
};

function toWindow(message: unknown): void {
    try {
        windowPort?.postMessage(message);
    } catch { /* window closed */ }
}

const runner = new CallMediaRunner({
    onAudio: (payload, seq) => toWindow({ t: 'a', d: new Uint8Array(payload), seq }),
    onVideo: (f) => toWindow({ t: 'v', k: f.key, ts: f.ts, d: new Uint8Array(f.data) }),
    onKeyFrame: (why) => toWindow({ t: 'k', why }),
    onPeerMedia: (server) => post({ event: 'peerMedia', server }),
    onDiag: (line) => post({ event: 'diag', line }),
});

function toBuffer(d: unknown): Buffer | null {
    if (Buffer.isBuffer(d)) return d;
    if (d instanceof Uint8Array) return Buffer.from(d.buffer, d.byteOffset, d.byteLength);
    if (d instanceof ArrayBuffer) return Buffer.from(d);
    return null;
}

function attachWindow(port: WindowPort): void {
    try {
        windowPort?.close();
    } catch { /* already closed */ }
    windowPort = port;
    port.on('message', (e) => {
        const m = e?.data;
        if (!m) return;
        if (m.t === 'a') {
            const frame = toBuffer(m.d);
            if (frame) runner.sendAudio(frame);
        } else if (m.t === 'v') {
            const frame = toBuffer(m.d);
            if (frame) runner.sendVideo(m.k === true, frame);
        } else if (m.t === 'pli') {
            runner.requestKeyFrame();
        }
    });
    port.start();
}

async function handle(msg: any): Promise<Record<string, unknown>> {
    switch (msg.op) {
        case 'prepare':
            return { ...(await runner.prepare(msg.params)) };
        case 'start':
            return { server: runner.start(msg.server ?? null) };
        case 'stop':
            return { stats: await runner.stop() };
        case 'stats':
            return { stats: runner.stats() };
        default:
            throw new Error(`unknown op ${String(msg.op)}`);
    }
}

process.on('uncaughtException', (err) => post({ event: 'diag', line: `worker: ${err?.message || err}` }));
process.on('unhandledRejection', (err: any) => post({ event: 'diag', line: `worker: ${err?.message || err}` }));

parentPort?.on('message', (e: { data: any; ports?: WindowPort[] }) => {
    const msg = e?.data || {};
    if (msg.op === 'port') {
        if (e.ports?.[0]) attachWindow(e.ports[0]);
        return;
    }
    handle(msg).then(
        (result) => post({ id: msg.id, ok: true, ...result }),
        (err) => post({ id: msg.id, ok: false, error: String(err?.message || err) }),
    );
});
