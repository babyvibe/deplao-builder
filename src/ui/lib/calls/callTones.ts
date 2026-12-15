/**
 * Tones of the Zalo call window, synthesized (no audio files): the ringback while the peer's phone rings (425 Hz, 1 s on /
 * 4 s off, like Vietnamese phone networks), a soft two-note ringtone for an incoming call, and a short tone when the call ends.
 */

export type CallToneLoop = 'ringback' | 'ringtone' | null;

const RINGBACK_PERIOD_MS = 5000;
const RINGTONE_PERIOD_MS = 2400;

export class CallTones {
    private ctx: AudioContext | null = null;
    private out: GainNode | null = null;
    private timer: ReturnType<typeof setInterval> | null = null;
    private loop: CallToneLoop = null;

    private context(): AudioContext | null {
        try {
            if (!this.ctx) this.ctx = new AudioContext({ latencyHint: 'interactive' });
            if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined);
            return this.ctx;
        } catch {
            return null;
        }
    }

    /** One note: `freq` Hz from `at` (context time) for `dur` s, with short fades so it does not click. */
    private note(ctx: AudioContext, dest: AudioNode, freq: number, at: number, dur: number, volume: number): void {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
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

    private cycle(): void {
        const ctx = this.ctx;
        const out = this.out;
        if (!ctx || !out) return;
        const t = ctx.currentTime + 0.03;
        if (this.loop === 'ringback') {
            this.note(ctx, out, 425, t, 1.0, 0.12);
        } else if (this.loop === 'ringtone') {
            this.note(ctx, out, 659.25, t, 0.22, 0.16);
            this.note(ctx, out, 880, t + 0.26, 0.22, 0.16);
            this.note(ctx, out, 659.25, t + 0.8, 0.22, 0.16);
            this.note(ctx, out, 880, t + 1.06, 0.22, 0.16);
        }
    }

    /** Start (or keep) a repeating tone; null stops it at once. */
    play(loop: CallToneLoop): void {
        if (loop === this.loop) return;
        this.stopLoop();
        if (!loop) return;
        const ctx = this.context();
        if (!ctx) return;
        this.loop = loop;
        this.out = ctx.createGain();
        this.out.connect(ctx.destination);
        this.cycle();
        this.timer = setInterval(() => this.cycle(), loop === 'ringback' ? RINGBACK_PERIOD_MS : RINGTONE_PERIOD_MS);
    }

    private stopLoop(): void {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
        this.loop = null;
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
