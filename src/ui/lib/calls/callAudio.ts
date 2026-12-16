/**
 * Microphone and speaker of the Zalo call window.
 *
 * Out: getUserMedia (echo cancellation, noise suppression) → worklet zwc-capture (20 ms frames) → WebCodecs AudioEncoder (Opus,
 * 24 kbps, 20 ms) → the port to the call media process (CallPortLink, type 'a'), which wraps the frames in RTP / SRTP for
 * Zalo's relay.
 * In: Opus frames from that port → AudioDecoder → worklet zwc-playback (small jitter buffer) → the speaker.
 *
 * Nothing is sent before `setSending(true)` (the call is connecting / connected); muted sends silence, so the stream keeps going.
 */
// A file of its own (no-inline): Vite would inline this small worklet as a data: URL, which the installed build's CSP
// (electron/app/rendererCsp.ts, script-src 'self') blocks, and addModule then fails with AbortError.
import workletUrl from './callAudioWorklet.js?url&no-inline';
import type { CallPortLink } from './callPortLink';

const SAMPLE_RATE = 48_000;
const OPUS_BITRATE = 24_000;
/** Encoder input waiting longer than this (frames) is dropped: a stalled encoder must not build up delay. */
const MAX_ENCODE_QUEUE = 10;
const MIC: MediaStreamConstraints = {
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    video: false,
};
/** getUserMedia failures worth another try: a microphone busy for a moment (a headset just plugged in, another app). */
const MIC_RETRY_ERRORS = new Set(['NotReadableError', 'AbortError', 'TrackStartError']);
const MIC_RETRIES = 2;
/** Error name of a failure after the microphone opened (worklet, Opus encoder): not the microphone's fault. */
export const AUDIO_SETUP_ERROR = 'AudioSetupError';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface CallAudioHooks {
    log(line: string): void;
}

/** The DOMException name of a getUserMedia failure (NotAllowedError, NotFoundError, NotReadableError…). */
export function micErrorName(err: unknown): string {
    const name = (err as { name?: unknown })?.name;
    return typeof name === 'string' && name ? name : 'Error';
}

/** Name and message of a call audio failure, for the log. */
export function micErrorDetail(err: unknown): string {
    const message = (err as { message?: unknown })?.message;
    return typeof message === 'string' && message ? `${micErrorName(err)}: ${message}` : micErrorName(err);
}

function audioSetupError(err: unknown): Error {
    const e = new Error(micErrorDetail(err));
    e.name = AUDIO_SETUP_ERROR;
    return e;
}

export class CallAudio {
    private ctx: AudioContext | null = null;
    private stream: MediaStream | null = null;
    private source: MediaStreamAudioSourceNode | null = null;
    private capture: AudioWorkletNode | null = null;
    private playback: AudioWorkletNode | null = null;
    /** Zero-gain sink: pulls the capture worklet without playing the microphone back into the speaker. */
    private captureSink: GainNode | null = null;
    /** Microphone path to the recorder (gain 0 while muted → channel 0 is silence when muted). */
    private micGain: GainNode | null = null;
    private recordMix: AudioWorkletNode | null = null;
    private recordDest: MediaStreamAudioDestinationNode | null = null;
    private recorder: MediaRecorder | null = null;
    private recordChunkHandler: ((chunk: Uint8Array) => void) | null = null;
    private recordChain: Promise<void> = Promise.resolve();
    private recordStartedAt = 0;
    private recording = false;
    private encoder: AudioEncoder | null = null;
    private decoder: AudioDecoder | null = null;
    private sending = false;
    private muted = false;
    private closed = false;
    private opening: Promise<void> | null = null;
    private encTs = 0;
    private decTs = 0;
    private lastSeq = -1;
    private sentFrames = 0;
    private playedFrames = 0;
    private decodeErrors = 0;

    constructor(private readonly hooks: CallAudioHooks, private readonly link: CallPortLink) {
        link.on('a', (m) => this.onRemote(m));
        link.onAttach(() => {
            this.lastSeq = -1;
        });
    }

    get micOpen(): boolean {
        return Boolean(this.stream);
    }

    /** Open the microphone and the audio graph (once). Rejects with getUserMedia's error. */
    openMic(): Promise<void> {
        if (!this.opening) this.opening = this.open();
        return this.opening;
    }

    private async open(): Promise<void> {
        const stream = await this.getMic();
        if (!stream) return;
        if (this.closed) {
            stream.getTracks().forEach((t) => t.stop());
            return;
        }
        this.stream = stream;
        this.applyMute();
        try {
            await this.setupGraph(stream);
        } catch (err) {
            throw audioSetupError(err);
        }
    }

    /** The microphone, tried again while it is busy for a moment; null when the call window closed meanwhile. */
    private async getMic(): Promise<MediaStream | null> {
        for (let i = 0; ; i++) {
            try {
                return await navigator.mediaDevices.getUserMedia(MIC);
            } catch (err) {
                const name = micErrorName(err);
                if (this.closed || i >= MIC_RETRIES || !MIC_RETRY_ERRORS.has(name)) throw err;
                this.hooks.log(`audio: micro bận (${name}), thử lại`);
                await sleep(500 * (i + 1));
                if (this.closed) return null;
            }
        }
    }

    private async setupGraph(stream: MediaStream): Promise<void> {
        const ctx = this.ensureContext();
        await ctx.audioWorklet.addModule(workletUrl);
        if (ctx.state !== 'running') await ctx.resume().catch(() => undefined);
        if (this.closed) return;

        this.source = ctx.createMediaStreamSource(stream);
        // Pull the capture worklet with a silent sink (the microphone itself must not be played back to the speaker).
        this.capture = new AudioWorkletNode(ctx, 'zwc-capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
        this.capture.port.onmessage = (e) => this.onCaptured(e.data);
        this.source.connect(this.capture);
        const sink = ctx.createGain();
        sink.gain.value = 0;
        this.capture.connect(sink);
        sink.connect(ctx.destination);
        this.captureSink = sink;
        // Separate microphone branch for the call recorder (connected to the recorder mix only while recording).
        const micGain = ctx.createGain();
        micGain.gain.value = this.muted ? 0 : 1;
        this.capture.connect(micGain);
        this.micGain = micGain;

        this.playback = new AudioWorkletNode(ctx, 'zwc-playback', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
        this.playback.connect(ctx.destination);

        await this.setupEncoder(ctx.sampleRate);
        this.hooks.log(`audio: micro mở, ${ctx.sampleRate} Hz`);
    }

    private ensureContext(): AudioContext {
        if (!this.ctx) this.ctx = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' });
        return this.ctx;
    }

    private async setupEncoder(sampleRate: number): Promise<void> {
        const full = {
            codec: 'opus', sampleRate, numberOfChannels: 1, bitrate: OPUS_BITRATE,
            opus: { frameDuration: 20_000, complexity: 5, useinbandfec: true, packetlossperc: 10, usedtx: false, application: 'voip' },
        } as AudioEncoderConfig;
        const basic: AudioEncoderConfig = { codec: 'opus', sampleRate, numberOfChannels: 1, bitrate: OPUS_BITRATE, opus: { frameDuration: 20_000 } };
        let config = basic;
        try {
            if ((await AudioEncoder.isConfigSupported(full)).supported) config = full;
        } catch { /* keep the basic config */ }
        const encoder = new AudioEncoder({
            output: (chunk) => {
                if (!this.sending || !this.link.attached) return;
                const d = new Uint8Array(chunk.byteLength);
                chunk.copyTo(d);
                if (this.link.post({ t: 'a', d })) this.sentFrames++;
            },
            error: (err) => this.hooks.log(`audio: encoder ${err?.message || err}`),
        });
        encoder.configure(config);
        this.encoder = encoder;
    }

    private onCaptured(samples: unknown): void {
        const encoder = this.encoder;
        const ctx = this.ctx;
        if (!(samples instanceof Float32Array) || !encoder || !ctx || encoder.state !== 'configured') return;
        if (!this.sending || !this.link.attached) return;
        if (encoder.encodeQueueSize > MAX_ENCODE_QUEUE) return;
        if (this.muted) samples.fill(0);
        const data = new AudioData({
            format: 'f32-planar', sampleRate: ctx.sampleRate, numberOfFrames: samples.length, numberOfChannels: 1, timestamp: this.encTs, data: samples as Float32Array<ArrayBuffer>,
        });
        this.encTs += Math.round((samples.length * 1e6) / ctx.sampleRate);
        try {
            encoder.encode(data);
        } finally {
            data.close();
        }
    }

    private ensureDecoder(): AudioDecoder | null {
        if (this.closed) return null;
        if (this.decoder && this.decoder.state === 'configured') return this.decoder;
        try {
            const decoder = new AudioDecoder({
                output: (data) => {
                    try {
                        const frames = data.numberOfFrames;
                        const pcm = new Float32Array(frames);
                        data.copyTo(pcm, { planeIndex: 0, format: 'f32-planar' });
                        this.playback?.port.postMessage(pcm, [pcm.buffer]);
                        this.playedFrames++;
                    } finally {
                        data.close();
                    }
                },
                error: (err) => {
                    this.decodeErrors++;
                    if (this.decodeErrors <= 3) this.hooks.log(`audio: decoder ${err?.message || err}`);
                },
            });
            decoder.configure({ codec: 'opus', sampleRate: this.ctx?.sampleRate || SAMPLE_RATE, numberOfChannels: 1 });
            this.decoder = decoder;
            return decoder;
        } catch (err: any) {
            this.hooks.log(`audio: decoder ${err?.message || err}`);
            return null;
        }
    }

    private onRemote(m: any): void {
        if (this.closed || !(m.d instanceof Uint8Array) || !m.d.byteLength) return;
        if (!this.playback) return;
        const seq = Number(m.seq);
        if (Number.isInteger(seq)) {
            // a frame that comes after a newer one is too late to play
            if (this.lastSeq >= 0) {
                const ahead = (seq - this.lastSeq) & 0xffff;
                if (ahead === 0 || ahead > 0x8000) return;
            }
            this.lastSeq = seq;
        }
        const decoder = this.ensureDecoder();
        if (!decoder) return;
        this.decTs += 20_000;
        try {
            decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: this.decTs, data: m.d }));
        } catch (err: any) {
            this.decodeErrors++;
            if (this.decodeErrors <= 3) this.hooks.log(`audio: decode ${err?.message || err}`);
        }
    }

    /**
     * Starts a stereo recording (channel 0 = microphone, channel 1 = the peer as played) as WebM/Opus, delivered as
     * chunks every ~2 s. Returns false when the audio graph or MediaRecorder is not available. Call only while the
     * microphone is open.
     */
    async startRecording(onChunk: (chunk: Uint8Array) => void): Promise<boolean> {
        if (this.closed || this.recording) return false;
        const ctx = this.ctx;
        if (!ctx || !this.capture || !this.playback || !this.micGain) return false;
        if (typeof MediaRecorder === 'undefined') return false;
        const mime = ['audio/webm;codecs=opus', 'audio/webm'].find((t) => MediaRecorder.isTypeSupported?.(t)) || '';
        if (!mime) return false;
        try {
            const mix = new AudioWorkletNode(ctx, 'zwc-mix', {
                numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit',
            });
            const dest = ctx.createMediaStreamDestination();
            this.micGain.connect(mix, 0, 0);
            this.playback.connect(mix, 0, 1);
            mix.connect(dest);
            const recorder = new MediaRecorder(dest.stream, { mimeType: mime, audioBitsPerSecond: 32_000 });
            this.recording = true;
            this.recordStartedAt = Date.now();
            this.recordMix = mix;
            this.recordDest = dest;
            this.recorder = recorder;
            this.recordChunkHandler = onChunk;
            this.recordChain = Promise.resolve();
            recorder.ondataavailable = (ev) => {
                const blob = ev.data;
                if (!blob || !blob.size) return;
                this.recordChain = this.recordChain.then(async () => {
                    try {
                        const buf = new Uint8Array(await blob.arrayBuffer());
                        if (buf.length) this.recordChunkHandler?.(buf);
                    } catch (err: any) {
                        this.hooks.log(`record: chunk ${err?.message || err}`);
                    }
                });
            };
            recorder.onerror = (ev: any) => {
                this.hooks.log(`record: recorder ${ev?.error?.message || ev?.error || 'error'}`);
            };
            recorder.start(2000);
            this.hooks.log('record: started');
            return true;
        } catch (err: any) {
            this.hooks.log(`record: start ${err?.message || err}`);
            this.detachRecorder();
            return false;
        }
    }

    /** Stops the recorder, waits for its last chunk and returns the recording's start and duration. */
    async stopRecording(): Promise<{ startedAt: number; durationMs: number } | null> {
        const recorder = this.recorder;
        if (!recorder || !this.recording) return null;
        if (recorder.state !== 'inactive') {
            await new Promise<void>((resolve) => {
                let done = false;
                const finish = () => {
                    if (done) return;
                    done = true;
                    resolve();
                };
                recorder.addEventListener('stop', finish, { once: true });
                try {
                    recorder.stop();
                } catch {
                    finish();
                }
                // A stalled MediaRecorder must not keep the end of the call waiting forever.
                setTimeout(finish, 2000);
            });
        }
        await this.recordChain.catch(() => undefined);
        const startedAt = this.recordStartedAt;
        const durationMs = Math.max(0, Date.now() - startedAt);
        this.recording = false;
        this.recordChunkHandler = null;
        this.detachRecorder();
        this.hooks.log('record: stopped');
        return { startedAt, durationMs };
    }

    get isRecording(): boolean {
        return this.recording;
    }

    /** Unhooks the recorder mix and releases the MediaStreamDestination (safe to call more than once). */
    private detachRecorder(): void {
        const rec = this.recorder;
        this.recorder = null;
        if (rec) {
            try {
                if (rec.state !== 'inactive') rec.stop();
            } catch { /* inactive */ }
        }
        try { this.micGain?.disconnect(this.recordMix!); } catch { /* not connected */ }
        try { this.playback?.disconnect(this.recordMix!); } catch { /* not connected */ }
        try { this.recordMix?.disconnect(); } catch { /* not connected */ }
        try { this.recordMix?.port.close(); } catch { /* gone */ }
        try { this.recordDest?.stream.getTracks().forEach((t) => t.stop()); } catch { /* gone */ }
        this.recordMix = null;
        this.recordDest = null;
        this.recording = false;
    }

    setSending(on: boolean): void {
        this.sending = on;
    }

    setMuted(on: boolean): void {
        this.muted = on;
        this.applyMute();
    }

    private applyMute(): void {
        this.stream?.getAudioTracks().forEach((t) => {
            t.enabled = !this.muted;
        });
        if (this.micGain) this.micGain.gain.value = this.muted ? 0 : 1;
    }

    /** Counters for the log at the end of a call. */
    stats(): { sent: number; played: number; decodeErrors: number } {
        return { sent: this.sentFrames, played: this.playedFrames, decodeErrors: this.decodeErrors };
    }

    /** Release the microphone and everything else. */
    close(): void {
        if (this.closed) return;
        this.closed = true;
        this.sending = false;
        this.stopRecording().catch(() => undefined);
        this.stream?.getTracks().forEach((t) => t.stop());
        this.stream = null;
        try {
            this.source?.disconnect();
            this.capture?.disconnect();
            this.captureSink?.disconnect();
            this.micGain?.disconnect();
            this.playback?.disconnect();
        } catch { /* already disconnected */ }
        for (const codec of [this.encoder, this.decoder]) {
            try {
                if (codec && codec.state !== 'closed') codec.close();
            } catch { /* closed */ }
        }
        this.encoder = null;
        this.decoder = null;
        void this.ctx?.close().catch(() => undefined);
        this.ctx = null;
    }
}
