/**
 * Camera and the peer's picture in a Zalo video call window.
 *
 * Out: getUserMedia (640×480, 24 fps) → camera frames (MediaStreamTrackProcessor, else an off-page <video> sampled on a timer:
 * neither stops when the window is minimized) → WebCodecs VideoEncoder (H.264, Constrained Baseline first, Annex-B, 900 kbps,
 * a key frame every 10 s and whenever the peer or the media process asks) → the port to the call media process (type 'v'),
 * which cuts the frames into RTP packets for Zalo's relay.
 * In: whole H.264 frames from that port → VideoDecoder (configured from the SPS of the first key frame) → a <canvas>. A decoder
 * error or a backlog drops the decoder and asks the peer for a key frame (type 'pli').
 *
 * Nothing is sent before `setSending(true)` (the call is connected). Follows zcall-web extension/src/media.js (BSD-3-Clause).
 */
import type { CallPortLink } from './callPortLink';

const VIDEO_FPS = 24;
const VIDEO_BITRATE = 900_000;
/** Besides the key frames the peer asks for. */
const KEY_EVERY_MS = 10_000;
const MAX_DECODE_QUEUE = 10;
const MAX_ENCODE_QUEUE = 2;
/** Constrained Baseline first: every phone decodes it. */
const H264_CODECS = ['avc1.42e01f', 'avc1.42001f', 'avc1.4d401f', 'avc1.640028'];
/** Long side of the picture we send; the camera is asked for 640×480, a larger picture is scaled down. */
const MAX_SIDE = 640;
const CAMERA: MediaTrackConstraints = { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: VIDEO_FPS } };
/** A camera that was just released can still be busy for a moment. */
const CAMERA_RETRY_ERRORS = new Set(['NotReadableError', 'AbortError', 'TrackStartError']);
const CAMERA_RETRIES = 3;
/** Encoder failures before the call goes on without our picture. */
const MAX_ENCODER_FAILURES = 3;
const MAX_LOGGED_ERRORS = 5;

export interface CallVideoHooks {
    log(line: string): void;
    /** Our camera (for the preview), or null once it is off. */
    onLocalStream(stream: MediaStream | null): void;
    /** The peer's picture is on the canvas (first frame after the start or rearmRemote()), or not. */
    onRemotePicture(on: boolean): void;
}

export interface CallVideoStats {
    sent: number;
    keys: number;
    received: number;
    decodeErrors: number;
}

/** avc1.PPCCLL from the SPS of an Annex-B key frame; null when the frame has no SPS. */
export function avcCodecString(data: Uint8Array): string | null {
    for (let i = 0; i + 7 < data.length; i++) {
        if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1 && (data[i + 3] & 0x1f) === 7) {
            return `avc1.${[data[i + 4], data[i + 5], data[i + 6]].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
        }
    }
    return null;
}

/** The size we encode a camera picture at: even sides, the long side at most MAX_SIDE, same shape. */
export function sendSize(width: number, height: number): { width: number; height: number } {
    const k = Math.min(1, MAX_SIDE / Math.max(width, height, 1));
    return { width: Math.max(2, Math.round(width * k) & ~1), height: Math.max(2, Math.round(height * k) & ~1) };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The DOMException name of a getUserMedia failure (NotAllowedError, NotFoundError, NotReadableError…). */
export function cameraErrorName(err: unknown): string {
    const name = (err as { name?: unknown })?.name;
    return typeof name === 'string' && name ? name : 'Error';
}

export class CallVideo {
    private wantCamera = false;
    private opening: Promise<void> | null = null;
    private cameraStream: MediaStream | null = null;
    /** Bumped whenever the camera stops: the capture loop of an older stream ends. */
    private cameraGen = 0;
    private reader: ReadableStreamDefaultReader<VideoFrame> | null = null;
    private sampler: { el: HTMLVideoElement; timer: number | null } | null = null;
    private encoder: VideoEncoder | null = null;
    private encSize = '';
    private configuring = false;
    private encoderFailures = 0;
    private forceKey = true;
    private lastKeyAt = 0;
    private lastEncAt = 0;
    private sending = false;
    private scaler: OffscreenCanvas | null = null;
    private scalerCtx: OffscreenCanvasRenderingContext2D | null = null;
    private keyAsksLogged = 0;

    private decoder: VideoDecoder | null = null;
    private waitKey = true;
    private canvas: HTMLCanvasElement | null = null;
    private ctx2d: CanvasRenderingContext2D | null = null;
    private hasPicture = false;
    private closed = false;
    private sentFrames = 0;
    private keyFramesSent = 0;
    private receivedFrames = 0;
    private decodeErrors = 0;

    constructor(private readonly hooks: CallVideoHooks, private readonly link: CallPortLink) {
        link.on('v', (m) => this.onRemote(m));
        link.on('k', (m) => this.keyFrameAsked(String(m.why || '')));
    }

    /** The canvas the peer's picture is drawn on (null when it goes away). */
    setRemoteCanvas(canvas: HTMLCanvasElement | null): void {
        if (this.canvas === canvas) return;
        this.canvas = canvas;
        this.ctx2d = null;
    }

    /**
     * Open (on) or release (off) the camera. Rejects with getUserMedia's error, the camera then stays off. Turning it off while
     * it opens wins: the stream is released as soon as it comes.
     */
    setCamera(on: boolean): Promise<void> {
        this.wantCamera = on && !this.closed;
        if (!this.wantCamera) {
            this.stopCamera();
            return Promise.resolve();
        }
        if (this.cameraStream) return Promise.resolve();
        if (!this.opening) {
            this.opening = this.openCamera().finally(() => {
                this.opening = null;
            });
        }
        return this.opening;
    }

    private async openCamera(): Promise<void> {
        let stream: MediaStream | null = null;
        for (let i = 0; !stream; i++) {
            try {
                stream = await navigator.mediaDevices.getUserMedia({ video: CAMERA, audio: false });
            } catch (err) {
                if (!this.wantCamera) return;
                const name = cameraErrorName(err);
                if (i >= CAMERA_RETRIES || !CAMERA_RETRY_ERRORS.has(name)) throw err;
                this.hooks.log(`video: camera bận (${name}), thử lại`);
                await sleep(400 * (i + 1));
                if (!this.wantCamera) return;
            }
        }
        if (!this.wantCamera || this.closed) {
            stream.getTracks().forEach((t) => t.stop());
            return;
        }
        this.cameraStream = stream;
        const gen = ++this.cameraGen;
        const track = stream.getVideoTracks()[0];
        const s = track?.getSettings?.() ?? {};
        this.hooks.log(`video: camera mở ${s.width ?? '?'}x${s.height ?? '?'}, ${s.frameRate ? Math.round(s.frameRate) : '?'} fps`);
        this.forceKey = true;
        this.hooks.onLocalStream(stream);
        if (track) this.capture(stream, track, gen);
    }

    private stopCamera(): void {
        this.cameraGen++;
        const stream = this.cameraStream;
        this.cameraStream = null;
        const reader = this.reader;
        this.reader = null;
        reader?.cancel().catch(() => undefined);
        const sampler = this.sampler;
        this.sampler = null;
        if (sampler) {
            if (sampler.timer !== null) window.clearTimeout(sampler.timer);
            sampler.el.srcObject = null;
        }
        if (stream) {
            stream.getTracks().forEach((t) => t.stop());
            this.hooks.onLocalStream(null);
        }
    }

    /** Camera frames → the encoder, until the camera stops (gen changes). */
    private capture(stream: MediaStream, track: MediaStreamTrack, gen: number): void {
        const Processor = (globalThis as any).MediaStreamTrackProcessor;
        if (typeof Processor === 'function') {
            let reader: ReadableStreamDefaultReader<VideoFrame> | null = null;
            try {
                reader = new Processor({ track }).readable.getReader() as ReadableStreamDefaultReader<VideoFrame>;
            } catch (err: any) {
                this.hooks.log(`video: MediaStreamTrackProcessor ${err?.message || err}`);
            }
            if (reader) {
                const r = reader;
                this.reader = r;
                void (async () => {
                    for (;;) {
                        let next: ReadableStreamReadResult<VideoFrame>;
                        try {
                            next = await r.read();
                        } catch {
                            return; // the track stopped
                        }
                        if (next.done) return;
                        if (gen !== this.cameraGen || this.closed) {
                            next.value.close();
                            return;
                        }
                        this.onCameraFrame(next.value);
                    }
                })();
                return;
            }
        }
        this.sampleFromElement(stream, gen);
    }

    /** Without MediaStreamTrackProcessor: an off-page <video> of the camera, sampled on a timer. */
    private sampleFromElement(stream: MediaStream, gen: number): void {
        const el = document.createElement('video');
        el.muted = true;
        el.playsInline = true;
        el.srcObject = stream;
        void el.play().catch(() => undefined);
        const sampler: { el: HTMLVideoElement; timer: number | null } = { el, timer: null };
        this.sampler = sampler;
        const step = () => {
            sampler.timer = null;
            if (gen !== this.cameraGen || this.closed) return;
            if (this.sending && el.readyState >= 2 && el.videoWidth) {
                let frame: VideoFrame | null = null;
                try {
                    frame = new VideoFrame(el, { timestamp: Math.round(performance.now() * 1000) });
                } catch { /* no picture yet */ }
                if (frame) this.onCameraFrame(frame);
            }
            sampler.timer = window.setTimeout(step, 1000 / VIDEO_FPS);
        };
        step();
    }

    /** One camera frame: encoded when it is time for the next one, then always closed. */
    private onCameraFrame(frame: VideoFrame): void {
        try {
            if (!this.sending || this.encoderFailures >= MAX_ENCODER_FAILURES) return;
            const now = performance.now();
            if (now - this.lastEncAt < 1000 / VIDEO_FPS - 2) return;
            const { width, height } = sendSize(frame.displayWidth, frame.displayHeight);
            const encoder = this.encoder;
            if (!encoder || encoder.state !== 'configured' || this.encSize !== `${width}x${height}`) {
                if (!this.configuring) {
                    this.configuring = true;
                    void this.configure(width, height).finally(() => {
                        this.configuring = false;
                    });
                }
                return;
            }
            if (encoder.encodeQueueSize > MAX_ENCODE_QUEUE) return;
            this.lastEncAt = now;
            const key = this.forceKey || now - this.lastKeyAt > KEY_EVERY_MS;
            const input = width === frame.displayWidth && height === frame.displayHeight ? frame : this.scaled(frame, width, height);
            try {
                encoder.encode(input, { keyFrame: key });
            } finally {
                if (input !== frame) input.close();
            }
            if (key) {
                this.forceKey = false;
                this.lastKeyAt = now;
            }
        } catch (err: any) {
            this.onEncoderError(err);
        } finally {
            frame.close();
        }
    }

    private scaled(frame: VideoFrame, width: number, height: number): VideoFrame {
        if (!this.scaler || this.scaler.width !== width || this.scaler.height !== height) {
            this.scaler = new OffscreenCanvas(width, height);
            this.scalerCtx = this.scaler.getContext('2d');
        }
        this.scalerCtx?.drawImage(frame, 0, 0, width, height);
        return new VideoFrame(this.scaler, { timestamp: frame.timestamp });
    }

    private async configure(width: number, height: number): Promise<void> {
        for (const codec of H264_CODECS) {
            const config: VideoEncoderConfig = {
                codec, width, height, bitrate: VIDEO_BITRATE, framerate: VIDEO_FPS, latencyMode: 'realtime', avc: { format: 'annexb' },
            };
            try {
                if (!(await VideoEncoder.isConfigSupported(config)).supported) continue;
            } catch {
                continue;
            }
            if (this.closed) return;
            try {
                if (!this.encoder || this.encoder.state === 'closed') {
                    this.encoder = new VideoEncoder({ output: (chunk) => this.onChunk(chunk), error: (err) => this.onEncoderError(err) });
                }
                this.encoder.configure(config);
            } catch (err) {
                this.onEncoderError(err);
                return;
            }
            this.encSize = `${width}x${height}`;
            this.forceKey = true;
            this.hooks.log(`video: mã hoá ${codec} ${width}x${height}`);
            return;
        }
        this.encoderFailures = MAX_ENCODER_FAILURES;
        this.hooks.log('video: máy không mã hoá được H.264, cuộc gọi không gửi hình');
    }

    private onEncoderError(err: unknown): void {
        this.encoderFailures++;
        if (this.encoderFailures <= MAX_LOGGED_ERRORS) this.hooks.log(`video: encoder ${(err as any)?.message || err}`);
        const encoder = this.encoder;
        this.encoder = null;
        this.encSize = '';
        try {
            if (encoder && encoder.state !== 'closed') encoder.close();
        } catch { /* closed */ }
    }

    private onChunk(chunk: EncodedVideoChunk): void {
        if (!this.sending) return;
        const d = new Uint8Array(chunk.byteLength);
        chunk.copyTo(d);
        const key = chunk.type === 'key';
        if (this.link.post({ t: 'v', k: key, d })) {
            this.sentFrames++;
            if (key) this.keyFramesSent++;
        }
    }

    /** The peer (PLI) or the media process (our video starts, the network fell behind) needs a key frame. */
    private keyFrameAsked(why: string): void {
        this.forceKey = true;
        if (this.keyAsksLogged < MAX_LOGGED_ERRORS) {
            this.keyAsksLogged++;
            this.hooks.log(`video: xin khung khoá (${why})`);
        }
    }

    // ---- the peer's picture ---------------------------------------------------------------------------------------------

    private onRemote(m: any): void {
        if (this.closed || !(m.d instanceof Uint8Array) || !m.d.byteLength) return;
        const key = m.k === true;
        if (this.waitKey && !key) return;
        if (!this.decoder) {
            const codec = avcCodecString(m.d);
            if (!codec || !this.openDecoder(codec)) return; // a key frame without SPS: wait for the next one
        }
        const decoder = this.decoder!;
        this.waitKey = false;
        if (decoder.decodeQueueSize > MAX_DECODE_QUEUE) {
            this.resetDecoder('backlog');
            return;
        }
        try {
            decoder.decode(new EncodedVideoChunk({
                type: key ? 'key' : 'delta', timestamp: Math.round(((Number(m.ts) || 0) * 1000) / 90), data: m.d,
            }));
        } catch (err: any) {
            this.resetDecoder(String(err?.message || err));
        }
    }

    private openDecoder(codec: string): boolean {
        try {
            const decoder: VideoDecoder = new VideoDecoder({
                output: (frame) => this.draw(frame),
                error: (err) => {
                    if (this.decoder === decoder) this.resetDecoder(String(err?.message || err));
                },
            });
            decoder.configure({ codec, optimizeForLatency: true });
            this.decoder = decoder;
            this.hooks.log(`video: giải mã ${codec}`);
            return true;
        } catch (err: any) {
            this.decodeErrors++;
            if (this.decodeErrors <= MAX_LOGGED_ERRORS) this.hooks.log(`video: không mở được bộ giải mã ${codec}: ${err?.message || err}`);
            return false;
        }
    }

    /** Drop the decoder, wait for a key frame and ask the peer for one. */
    private resetDecoder(why: string): void {
        this.decodeErrors++;
        if (this.decodeErrors <= MAX_LOGGED_ERRORS) this.hooks.log(`video: giải mã lỗi (${why}), xin khung khoá`);
        const decoder = this.decoder;
        this.decoder = null;
        this.waitKey = true;
        try {
            if (decoder && decoder.state !== 'closed') decoder.close();
        } catch { /* closed */ }
        this.link.post({ t: 'pli' });
    }

    private draw(frame: VideoFrame): void {
        try {
            const canvas = this.canvas;
            if (!canvas || this.closed) return;
            const width = frame.displayWidth;
            const height = frame.displayHeight;
            if (canvas.width !== width || canvas.height !== height) {
                canvas.width = width;
                canvas.height = height;
            }
            if (!this.ctx2d) this.ctx2d = canvas.getContext('2d', { alpha: false });
            this.ctx2d?.drawImage(frame, 0, 0, width, height);
            this.receivedFrames++;
            if (!this.hasPicture) {
                this.hasPicture = true;
                this.hooks.onRemotePicture(true);
            }
        } finally {
            frame.close();
        }
    }

    /** The peer turned its camera back on: show its picture again from its next frame, which should be a key frame. */
    rearmRemote(): void {
        if (this.hasPicture) {
            this.hasPicture = false;
            this.hooks.onRemotePicture(false);
        }
        this.link.post({ t: 'pli' });
    }

    // ---- state ----------------------------------------------------------------------------------------------------------

    setSending(on: boolean): void {
        if (on && !this.sending) this.forceKey = true;
        this.sending = on && !this.closed;
    }

    stats(): CallVideoStats {
        return { sent: this.sentFrames, keys: this.keyFramesSent, received: this.receivedFrames, decodeErrors: this.decodeErrors };
    }

    /** Release the camera and the codecs. */
    close(): void {
        if (this.closed) return;
        this.closed = true;
        this.sending = false;
        this.wantCamera = false;
        this.stopCamera();
        for (const codec of [this.encoder, this.decoder]) {
            try {
                if (codec && codec.state !== 'closed') codec.close();
            } catch { /* closed */ }
        }
        this.encoder = null;
        this.decoder = null;
        this.canvas = null;
        this.ctx2d = null;
    }
}
