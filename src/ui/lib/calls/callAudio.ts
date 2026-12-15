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
import workletUrl from './callAudioWorklet.js?url';
import type { CallPortLink } from './callPortLink';

const SAMPLE_RATE = 48_000;
const OPUS_BITRATE = 24_000;
/** Encoder input waiting longer than this (frames) is dropped: a stalled encoder must not build up delay. */
const MAX_ENCODE_QUEUE = 10;

export interface CallAudioHooks {
    log(line: string): void;
}

/** The DOMException name of a getUserMedia failure (NotAllowedError, NotFoundError, NotReadableError…). */
export function micErrorName(err: unknown): string {
    const name = (err as { name?: unknown })?.name;
    return typeof name === 'string' && name ? name : 'Error';
}

export class CallAudio {
    private ctx: AudioContext | null = null;
    private stream: MediaStream | null = null;
    private source: MediaStreamAudioSourceNode | null = null;
    private capture: AudioWorkletNode | null = null;
    private playback: AudioWorkletNode | null = null;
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
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
            video: false,
        });
        if (this.closed) {
            stream.getTracks().forEach((t) => t.stop());
            return;
        }
        this.stream = stream;
        this.applyMute();
        const ctx = this.ensureContext();
        await ctx.audioWorklet.addModule(workletUrl);
        if (ctx.state !== 'running') await ctx.resume().catch(() => undefined);
        if (this.closed) return;

        this.source = ctx.createMediaStreamSource(stream);
        // One silent output pulled by the destination keeps the capture worklet running
        this.capture = new AudioWorkletNode(ctx, 'zwc-capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
        this.capture.port.onmessage = (e) => this.onCaptured(e.data);
        this.source.connect(this.capture);
        this.capture.connect(ctx.destination);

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
        this.stream?.getTracks().forEach((t) => t.stop());
        this.stream = null;
        try {
            this.source?.disconnect();
            this.capture?.disconnect();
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
