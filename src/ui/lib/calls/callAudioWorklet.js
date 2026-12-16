/**
 * Audio worklets of the Zalo call window (lib/calls/callAudio.ts). Plain JS: added with audioWorklet.addModule from a
 * same-origin asset URL (the production CSP allows scripts from 'self' only).
 *
 * zwc-capture: microphone → 20 ms frames (Float32Array, mono) posted to the page, which encodes them to Opus; the
 *   processed microphone is also on the node's output so the call recorder can take it.
 * zwc-playback: decoded frames from the page → a 2 s ring → the speaker. Starts after 60 ms are buffered (again after an
 * underrun) and skips ahead when more than 300 ms pile up, so the delay never grows.
 * zwc-mix: two inputs (microphone, peer as played) → one stereo output (channel 0 = microphone, channel 1 = peer) for
 *   MediaRecorder (a call recording keeps both sides apart for transcription).
 */

class ZwcCapture extends AudioWorkletProcessor {
    constructor() {
        super();
        this.size = Math.round(sampleRate / 50);
        this.buf = new Float32Array(this.size);
        this.fill = 0;
    }

    process(inputs, outputs) {
        const ch = inputs[0] && inputs[0][0];
        if (ch) {
            // The output feeds the call recorder (the page routes it through a zero-gain node otherwise).
            const out = outputs[0];
            if (out && out[0]) out[0].set(ch);
            let i = 0;
            while (i < ch.length) {
                const n = Math.min(ch.length - i, this.size - this.fill);
                this.buf.set(ch.subarray(i, i + n), this.fill);
                this.fill += n;
                i += n;
                if (this.fill === this.size) {
                    this.port.postMessage(this.buf, [this.buf.buffer]);
                    this.buf = new Float32Array(this.size);
                    this.fill = 0;
                }
            }
        }
        return true;
    }
}

class ZwcPlayback extends AudioWorkletProcessor {
    constructor() {
        super();
        this.cap = Math.round(sampleRate * 2);
        this.ring = new Float32Array(this.cap);
        this.r = 0;
        this.w = 0;
        this.count = 0;
        this.playing = false;
        this.startAt = Math.round(sampleRate * 0.06);
        this.maxLag = Math.round(sampleRate * 0.3);
        this.keep = Math.round(sampleRate * 0.1);
        this.port.onmessage = (e) => {
            if (e.data === 'reset') {
                this.r = 0;
                this.w = 0;
                this.count = 0;
                this.playing = false;
            } else if (e.data instanceof Float32Array) {
                this.push(e.data);
            }
        };
    }

    push(samples) {
        for (let i = 0; i < samples.length; i++) {
            this.ring[this.w] = samples[i];
            this.w = (this.w + 1) % this.cap;
            if (this.count === this.cap) this.r = (this.r + 1) % this.cap;
            else this.count++;
        }
        if (this.count > this.maxLag) {
            const skip = this.count - this.keep;
            this.r = (this.r + skip) % this.cap;
            this.count -= skip;
        }
    }

    process(_inputs, outputs) {
        const out = outputs[0];
        const first = out[0];
        if (!this.playing && this.count >= this.startAt) this.playing = true;
        for (let i = 0; i < first.length; i++) {
            if (this.playing && this.count > 0) {
                first[i] = this.ring[this.r];
                this.r = (this.r + 1) % this.cap;
                this.count--;
            } else {
                first[i] = 0;
                if (this.playing) this.playing = false;
            }
        }
        for (let c = 1; c < out.length; c++) out[c].set(first);
        return true;
    }
}

/** Stereo recorder mix: channel 0 = microphone (capture output), channel 1 = peer (playback output). */
class ZwcMix extends AudioWorkletProcessor {
    process(inputs, outputs) {
        const mic = inputs[0] && inputs[0][0];
        const peer = inputs[1] && inputs[1][0];
        const out = outputs[0];
        if (!out) return true;
        const l = out[0];
        const r = out[1] || out[0];
        const n = l.length;
        for (let i = 0; i < n; i++) {
            l[i] = mic && i < mic.length ? mic[i] : 0;
            r[i] = peer && i < peer.length ? peer[i] : 0;
        }
        return true;
    }
}

registerProcessor('zwc-capture', ZwcCapture);
registerProcessor('zwc-playback', ZwcPlayback);
registerProcessor('zwc-mix', ZwcMix);
