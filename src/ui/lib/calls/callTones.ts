/**
 * Tones of the Zalo call window: the ringback while the peer's phone rings (425 Hz, 1 s on / 4 s off, like Vietnamese
 * phone networks), the incoming-call ringtone (original note sequences of shared/zalo/zaloCallRingtones, or a custom
 * audio file on this machine) and a short tone when the call ends.
 */
import { ZALO_CALL_RINGTONE_PATTERNS, builtinRingtonePattern } from '../../../shared/zalo/zaloCallRingtones';

export type CallToneLoop = 'ringback' | 'ringtone' | null;

export interface CallRingtone {
    id: string;
    /** local-media URL (or any playable URL) of a custom ringtone file. */
    src?: string;
}

const RINGBACK_PERIOD_MS = 5000;

export class CallTones {
    private ctx: AudioContext | null = null;
    private out: GainNode | null = null;
    private timer: ReturnType<typeof setInterval> | null = null;
    private loop: CallToneLoop = null;
    private ringtone: CallRingtone = { id: 'default' };
    private customAudio: HTMLAudioElement | null = null;

    private context(): AudioContext | null {
        try {
            if (!this.ctx) this.ctx = new AudioContext({ latencyHint: 'interactive' });
            if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined);
            return this.ctx;
        } catch {
            return null;
        }
    }

    /** One oscillator voice with short fades so it does not click. */
    private voice(ctx: AudioContext, dest: AudioNode, freq: number, at: number, dur: number, volume: number, type: 'sine' | 'triangle' | 'square'): void {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type;
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0, at);
        gain.gain.linearRampToValueAtTime(volume, at + 0.02);
        gain.gain.setValueAtTime(volume, at + Math.max(0.02, dur - 0.04));
        gain.gain.linearRampToValueAtTime(0, at + dur);
        osc.connect(gain);
        gain.connect(dest);
        osc.start(at);
        osc.stop(at + dur + 0.02);
    }

    /** One note (`freq` Hz from `at` for `dur` s) with an optional soft second harmonic for the music-box ring. */
    private note(ctx: AudioContext, dest: AudioNode, freq: number, at: number, dur: number, volume: number, type: 'sine' | 'triangle' | 'square' = 'sine', harmonic = 0): void {
        this.voice(ctx, dest, freq, at, dur, volume, type);
        if (harmonic > 0) this.voice(ctx, dest, freq * 2, at, dur, volume * harmonic, 'sine');
    }

    private pattern() {
        return builtinRingtonePattern(this.ringtone.id)
            || ZALO_CALL_RINGTONE_PATTERNS[0];
    }

    private cycle(): void {
        const ctx = this.ctx;
        const out = this.out;
        if (!ctx || !out) return;
        const t = ctx.currentTime + 0.03;
        if (this.loop === 'ringback') {
            this.note(ctx, out, 425, t, 1.0, 0.12);
        } else if (this.loop === 'ringtone') {
            const pattern = this.pattern();
            for (const n of pattern.notes) {
                this.note(ctx, out, n.freq, t + n.at, n.dur, n.volume, n.type, 0.18);
            }
        }
    }

    /** Choose the incoming ringtone; re-starts the loop when it is playing. */
    setRingtone(ringtone: CallRingtone | null | undefined): void {
        const next: CallRingtone = { id: ringtone?.id || 'default', ...(ringtone?.src ? { src: ringtone.src } : {}) };
        if (next.id === this.ringtone.id && next.src === this.ringtone.src) return;
        this.ringtone = next;
        if (this.loop === 'ringtone') {
            const was = this.loop;
            this.stopLoop();
            this.play(was);
        }
    }

    /** Start (or keep) a repeating tone; null stops it at once. */
    play(loop: CallToneLoop): void {
        if (loop === this.loop) return;
        this.stopLoop();
        if (!loop) return;

        if (loop === 'ringtone' && this.ringtone.id === 'custom' && this.ringtone.src) {
            try {
                const audio = new Audio(this.ringtone.src);
                audio.loop = true;
                audio.volume = 0.85;
                this.customAudio = audio;
                this.loop = loop;
                void audio.play().catch(() => {
                    // The custom file could not be played (moved / unsupported): fall back to the built-in default.
                    if (this.loop !== 'ringtone') return;
                    this.stopLoop();
                    this.ringtone = { id: 'default' };
                    this.play('ringtone');
                });
                return;
            } catch {
                this.ringtone = { id: 'default' };
            }
        }

        const ctx = this.context();
        if (!ctx) return;
        this.loop = loop;
        this.out = ctx.createGain();
        this.out.connect(ctx.destination);
        this.cycle();
        this.timer = setInterval(() => this.cycle(), loop === 'ringback' ? RINGBACK_PERIOD_MS : this.pattern().periodMs);
    }

    private stopLoop(): void {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
        this.loop = null;
        if (this.customAudio) {
            try {
                this.customAudio.pause();
                this.customAudio.currentTime = 0;
                this.customAudio.src = '';
            } catch { /* already gone */ }
            this.customAudio = null;
        }
        try {
            this.out?.disconnect();
        } catch { /* already disconnected */ }
        this.out = null;
    }

    /** Two short low beeps. */
    endTone(): void {
        this.stopLoop();
        const ctx = this.context();
        if (!ctx) return;
        const t = ctx.currentTime + 0.03;
        this.note(ctx, ctx.destination, 425, t, 0.18, 0.1);
        this.note(ctx, ctx.destination, 425, t + 0.3, 0.18, 0.1);
    }

    close(): void {
        this.stopLoop();
        const ctx = this.ctx;
        this.ctx = null;
        if (ctx) setTimeout(() => void ctx.close().catch(() => undefined), 800);
    }
}
