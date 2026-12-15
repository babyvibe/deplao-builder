/**
 * Dev builds only: `await __zaloCallProbe()` in DevTools runs step 0 of docs/plan-zalo-voice-video-calls.md for the Zalo 1-1
 * conversation that is open:
 *   1. which WebCodecs encoders / decoders this Electron has (H.264 + Opus), with a real one-frame H.264 encode;
 *   2. requestcall + InitZRTP to Zalo's relays, then cancel (`{ ring: true }` also lets the peer's phone ring a few seconds).
 * `__zaloCallProbe.events()` lists the call events Zalo sent (e.g. after calling this account from a phone).
 * Console output only: nothing here is shown in the app's UI.
 */
import { useAccountStore } from '../../store/accounts/accountStore';
import { useChatStore } from '../../store/chat/chatStore';

const H264_CODECS = ['avc1.42e01f', 'avc1.42001f', 'avc1.4d401f', 'avc1.640028'];

async function supported(fn: () => Promise<{ supported?: boolean }>): Promise<boolean | string> {
  try {
    return Boolean((await fn()).supported);
  } catch (err: any) {
    return `error: ${err?.message || err}`;
  }
}

/** Encode one 640x480 frame for real: isConfigSupported can say yes while the encoder still fails. */
async function encodeOneFrame(codec: string): Promise<Record<string, unknown>> {
  const VE = (window as any).VideoEncoder;
  if (!VE) return { ok: false, error: 'no VideoEncoder' };
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: Record<string, unknown>) => {
      if (settled) return;
      settled = true;
      try { encoder.close(); } catch { /* already closed */ }
      resolve(result);
    };
    const encoder = new VE({
      output: (chunk: any) => {
        const bytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(bytes);
        const annexB = bytes[0] === 0 && bytes[1] === 0 && (bytes[2] === 1 || (bytes[2] === 0 && bytes[3] === 1));
        finish({ ok: true, type: chunk.type, bytes: chunk.byteLength, annexB });
      },
      error: (e: any) => finish({ ok: false, error: String(e?.message || e) }),
    });
    try {
      encoder.configure({ codec, width: 640, height: 480, bitrate: 900_000, framerate: 24, latencyMode: 'realtime', avc: { format: 'annexb' } }); // px-ok: video frame size
      const canvas = new OffscreenCanvas(640, 480);
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#3366ff';
      ctx.fillRect(0, 0, 640, 480);
      const frame = new (window as any).VideoFrame(canvas, { timestamp: 0 });
      encoder.encode(frame, { keyFrame: true });
      frame.close();
      void encoder.flush().catch(() => { /* error() reports it */ });
    } catch (err: any) {
      finish({ ok: false, error: String(err?.message || err) });
    }
    setTimeout(() => finish({ ok: false, error: 'timeout' }), 5000);
  });
}

export async function checkCallCodecs(): Promise<Record<string, unknown>> {
  const w = window as any;
  const encode: Record<string, boolean | string> = {};
  for (const codec of H264_CODECS) {
    encode[codec] = await supported(() => w.VideoEncoder.isConfigSupported({
      codec, width: 640, height: 480, bitrate: 900_000, framerate: 24, latencyMode: 'realtime', avc: { format: 'annexb' }, // px-ok: video frame size
    }));
  }
  const firstOk = H264_CODECS.find((c) => encode[c] === true);
  return {
    h264Encode: encode,
    h264EncodeOneFrame: firstOk ? { codec: firstOk, ...(await encodeOneFrame(firstOk)) } : { ok: false, error: 'no supported H.264 config' },
    h264Decode: await supported(() => w.VideoDecoder.isConfigSupported({ codec: 'avc1.42e01f' })),
    opusEncode: await supported(() => w.AudioEncoder.isConfigSupported({
      codec: 'opus', sampleRate: 48000, numberOfChannels: 1, bitrate: 24000, opus: { frameDuration: 20000, complexity: 5, application: 'voip' },
    })),
    opusDecode: await supported(() => w.AudioDecoder.isConfigSupported({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1 })),
    audioWorklet: typeof w.AudioWorkletNode === 'function',
  };
}

function openZaloPeer(): { zaloId: string; peerId: string } | null {
  const zaloId = useAccountStore.getState().activeAccountId;
  const { activeThreadId, activeThreadType } = useChatStore.getState();
  const account = useAccountStore.getState().accounts?.find((a: any) => a.zalo_id === zaloId);
  if (!zaloId || !activeThreadId || activeThreadType === 1) return null;
  if (account?.channel && account.channel !== 'zalo') return null;
  return { zaloId, peerId: String(activeThreadId) };
}

export function installZaloCallProbe(): void {
  const w = window as any;
  if (w.__zaloCallProbe) return;
  const probe = async (opts: { ring?: boolean; video?: boolean; holdMs?: number; peerId?: string; zaloId?: string } = {}) => {
    const codecs = await checkCallCodecs();
    console.log('[ZaloCall] WebCodecs', codecs);
    const open = openZaloPeer();
    const zaloId = opts.zaloId || open?.zaloId;
    const peerId = opts.peerId || open?.peerId;
    if (!zaloId || !peerId) {
      console.warn('[ZaloCall] Mở một cuộc trò chuyện Zalo 1-1 trước (hoặc truyền { zaloId, peerId })');
      return { codecs };
    }
    console.log(`[ZaloCall] Thử gọi ${peerId} từ ${zaloId}${opts.ring ? ' (có đổ chuông)' : ''}…`);
    const res = await w.electronAPI?.zaloCall?.probe({ zaloId, peerId, video: Boolean(opts.video), ring: Boolean(opts.ring), holdMs: opts.holdMs });
    const r = res?.report;
    if (r) console.log(`[ZaloCall] ${r.verdict}`, { request: r.request, ringRing: r.ringRing, marks: r.marks, frameCounts: r.frameCounts });
    console.log('[ZaloCall] Kết quả', res);
    return { codecs, probe: res };
  };
  probe.events = async (zaloId?: string) => {
    const res = await w.electronAPI?.zaloCall?.recentEvents(zaloId);
    console.table(res?.events || []);
    return res;
  };
  probe.codecs = checkCallCodecs;
  w.__zaloCallProbe = probe;
}
