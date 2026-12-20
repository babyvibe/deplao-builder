/**
 * The Zalo call window (call.html → callWindow.tsx): who, the state or the call time, and the round buttons (accept / decline,
 * mute, camera, hang up). The call itself runs in main; this page shows `ZaloCallView` and runs the microphone and speaker
 * (lib/calls/callAudio.ts) once the view asks for the microphone, and in a video call the camera and the peer's picture
 * (lib/calls/callVideo.ts).
 *
 * Video call layout: the peer's picture fills the window once it comes, our camera sits in a small frame in the corner; before
 * that our own camera fills the window behind the name and the state, as on the phone.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { tr } from '../../../shared/i18n';
import type { ZaloCallEndReason, ZaloCallView } from '../../../shared/zalo/zaloCall';
import { cn } from '@/lib/cn';
import { applyRootFontPx } from '@/lib/app/uiScale';
import { Button } from '@/components/ui/button';
import { MicIcon, MicOffIcon, PhoneIcon, PhoneOffIcon, VideoIcon, VideoOffIcon } from '@/components/common/icons';
import { callBridge, onCallPort } from '@/lib/calls/callBridge';
import { AUDIO_SETUP_ERROR, CallAudio, micErrorDetail, micErrorName } from '@/lib/calls/callAudio';
import { CallPortLink } from '@/lib/calls/callPortLink';
import { CallTones } from '@/lib/calls/callTones';
import { CallVideo, cameraErrorName } from '@/lib/calls/callVideo';
import { callWindowRootFontPx } from '@/lib/calls/callWindowScale';

const LIVE_PHASES = new Set(['starting', 'calling', 'ringing', 'connecting', 'connected']);

function formatDuration(ms: number): string {
    const total = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n: number) => String(n).padStart(2, '0');
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function micErrorText(name: string | null): string {
    if (name === 'NotAllowedError' || name === 'SecurityError') return tr('Deplao chưa được phép dùng micro');
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return tr('Không tìm thấy micro');
    if (name === 'NotReadableError' || name === 'AbortError') return tr('Micro đang bận hoặc không phản hồi');
    if (name === AUDIO_SETUP_ERROR) return tr('Không khởi động được âm thanh cuộc gọi');
    return tr('Không mở được micro');
}

function cameraErrorText(name: string): string {
    if (name === 'NotAllowedError' || name === 'SecurityError') return tr('Deplao chưa được phép dùng camera');
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return tr('Không tìm thấy camera');
    if (name === 'NotReadableError' || name === 'AbortError') return tr('Camera đang bị ứng dụng khác dùng');
    return tr('Không mở được camera');
}

/** A call that could not start: the Boss machine's own failures (employee) first, then what Zalo answered. */
function refusedText(view: ZaloCallView): string | null {
    switch (view.refusal) {
        case 'host_offline': return tr('Tài khoản Zalo này đang mất kết nối trên máy Boss');
        case 'host_unreachable': return tr('Không kết nối tới máy Boss để gọi');
        case 'host_refused': return tr('Máy Boss không nhận lệnh gọi');
        case 'no_response': return tr('Zalo không phản hồi. Kiểm tra mạng rồi gọi lại');
        case 'no_relay': return tr('Zalo chưa mở được cuộc gọi tới người này. Thử gọi lại sau');
        default: return null;
    }
}

function endText(view: ZaloCallView, micError: string | null): string {
    const reason: ZaloCallEndReason | null = view.endReason;
    if (reason === 'call_refused' || reason === 'request_refused') {
        const text = refusedText(view);
        if (text) return text;
    }
    switch (reason) {
        case 'hangup': return tr('Đã kết thúc cuộc gọi');
        case 'peer_hangup': return tr('Bên kia đã kết thúc cuộc gọi');
        case 'declined': return tr('Đã từ chối cuộc gọi');
        case 'peer_declined': return tr('Bên kia đã từ chối');
        case 'peer_unavailable': return tr('Bên kia không nghe máy được');
        case 'busy': return tr('Bên kia đang bận');
        case 'no_answer': return tr('Không có người nghe máy');
        case 'unreachable': return tr('Không liên lạc được với máy bên kia');
        case 'missed': return tr('Cuộc gọi nhỡ');
        case 'answered_elsewhere': return tr('Đã nghe trên thiết bị khác');
        case 'relay_failed': return tr('Không kết nối được máy chủ cuộc gọi của Zalo');
        case 'call_refused': return view.errorCode ? tr('Zalo không cho gọi lúc này (mã {{code}})', { code: view.errorCode }) : tr('Zalo không cho gọi lúc này');
        case 'request_refused': return tr('Zalo không chuyển được cuộc gọi');
        case 'media_failed': return view.video ? tr('Mất kết nối cuộc gọi') : tr('Mất kết nối âm thanh');
        case 'mic_error': return micErrorText(micError);
        case 'account_offline': return tr('Tài khoản Zalo đang mất kết nối');
        default: return tr('Cuộc gọi không thành công');
    }
}

function statusText(view: ZaloCallView, now: number): string {
    switch (view.phase) {
        case 'starting': return tr('Đang mở micro…');
        case 'calling': return tr('Đang gọi…');
        case 'ringing': return tr('Đang đổ chuông…');
        case 'incoming': return view.video ? tr('Cuộc gọi video đến') : tr('Cuộc gọi thoại đến');
        case 'connecting': return tr('Đang kết nối…');
        case 'connected': return formatDuration(now - (view.connectedAt ?? now));
        default: return '';
    }
}

type RoundTone = 'danger' | 'success' | 'neutral' | 'on';

const ROUND_TONES: Record<RoundTone, string> = {
    danger: 'bg-destructive text-destructive-foreground hover:bg-destructive/90',
    success: 'bg-success text-white hover:bg-success/90',
    neutral: 'bg-muted text-foreground hover:bg-accent',
    on: 'bg-foreground text-background hover:bg-foreground/90',
};

/** Over a picture: see-through neutral buttons, white "on" buttons. */
const ROUND_TONES_OVER_VIDEO: Record<RoundTone, string> = {
    ...ROUND_TONES,
    neutral: 'bg-white/15 text-white backdrop-blur-sm hover:bg-white/25',
    on: 'bg-white text-black hover:bg-white/90',
};

function RoundButton({ label, tone, onClick, disabled, pressed, overVideo, compact, children }: {
    label: string;
    tone: RoundTone;
    onClick: () => void;
    disabled?: boolean;
    pressed?: boolean;
    overVideo?: boolean;
    /** Four buttons in one row (video + recording): narrower label column so the row still fits the call window. */
    compact?: boolean;
    children: React.ReactNode;
}) {
    return (
        <div className={cn('flex flex-col items-center gap-2', compact ? 'w-16' : 'w-20')}>
            <button
                type="button"
                aria-label={label}
                aria-pressed={pressed}
                disabled={disabled}
                onClick={onClick}
                className={cn(
                    'press flex size-14 items-center justify-center rounded-full',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
                    'disabled:cursor-not-allowed disabled:opacity-60',
                    (overVideo ? ROUND_TONES_OVER_VIDEO : ROUND_TONES)[tone],
                )}
            >
                {children}
            </button>
            <span className={cn('text-center text-13 leading-tight', overVideo ? 'text-white/90 drop-shadow' : 'text-muted-foreground')}>{label}</span>
        </div>
    );
}

function PeerAvatar({ name, src, pulse }: { name: string; src: string; pulse: boolean }) {
    const [broken, setBroken] = useState(false);
    useEffect(() => setBroken(false), [src]);
    const initial = (name.trim()[0] || '?').toUpperCase();
    return (
        <div className="relative size-24 shrink-0">
            {pulse && <span aria-hidden className="absolute inset-0 rounded-full bg-primary/25 motion-safe:animate-ping" />}
            {src && !broken ? (
                <img
                    src={src}
                    alt=""
                    draggable={false}
                    referrerPolicy="no-referrer"
                    onError={() => setBroken(true)}
                    className="relative size-24 rounded-full object-cover"
                />
            ) : (
                <div className="relative flex size-24 items-center justify-center rounded-full bg-accent text-3xl font-semibold text-foreground">
                    {initial}
                </div>
            )}
        </div>
    );
}

function MiniAvatar({ name, src, pulse }: { name: string; src: string; pulse: boolean }) {
    const [broken, setBroken] = useState(false);
    useEffect(() => setBroken(false), [src]);
    const initial = (name.trim()[0] || '?').toUpperCase();
    return (
        <div className="relative size-10 shrink-0">
            {pulse && <span aria-hidden className="absolute inset-0 rounded-full bg-primary/25 motion-safe:animate-ping" />}
            {src && !broken ? (
                <img
                    src={src}
                    alt=""
                    draggable={false}
                    referrerPolicy="no-referrer"
                    onError={() => setBroken(true)}
                    className="relative size-10 rounded-full object-cover"
                />
            ) : (
                <div className="relative flex size-10 items-center justify-center rounded-full bg-accent text-sm font-semibold text-foreground">
                    {initial}
                </div>
            )}
        </div>
    );
}

function Chip({ overVideo, children }: { overVideo: boolean; children: React.ReactNode }) {
    return (
        <div className={cn(
            'flex items-center gap-1.5 rounded-full px-3 py-1 text-13',
            overVideo ? 'bg-black/45 text-white backdrop-blur-sm' : 'bg-muted text-muted-foreground',
        )}>
            {children}
        </div>
    );
}

export function CallScreen() {
    const bridge = useMemo(() => callBridge(), []);
    /** Corner notification window (call.html?mini=1): a compact incoming-call card instead of the full call window. */
    const mini = useMemo(() => new URLSearchParams(location.search).get('mini') === '1', []);
    const [view, setView] = useState<ZaloCallView | null>(null);
    const [micError, setMicError] = useState<string | null>(null);
    const [cameraError, setCameraError] = useState<string | null>(null);
    const [localStream, setLocalStream] = useState<MediaStream | null>(null);
    const [remotePicture, setRemotePicture] = useState(false);
    const [now, setNow] = useState(() => Date.now());
    const [busyAction, setBusyAction] = useState<string | null>(null);
    const [recording, setRecording] = useState(false);
    const [recordingStartedAt, setRecordingStartedAt] = useState(0);
    const [recordError, setRecordError] = useState<string | null>(null);
    const recordingRef = useRef(false);
    const recordBusyRef = useRef(false);
    const autoRecordedRef = useRef(false);
    const audioRef = useRef<CallAudio | null>(null);
    const videoRef = useRef<CallVideo | null>(null);
    const tonesRef = useRef<CallTones | null>(null);
    const remoteCanvasEl = useRef<HTMLCanvasElement | null>(null);
    const isVideoRef = useRef(false);

    // Audio and video engines on one port to the call media process, and the view; then tell main the page is ready
    useEffect(() => {
        if (!bridge) return undefined;
        const link = new CallPortLink();
        const log = (line: string) => bridge.log(line);
        const audio = new CallAudio({ log }, link);
        const video = new CallVideo({ log, onLocalStream: setLocalStream, onRemotePicture: setRemotePicture }, link);
        video.setRemoteCanvas(remoteCanvasEl.current);
        const tones = new CallTones();
        audioRef.current = audio;
        videoRef.current = video;
        tonesRef.current = tones;
        const offPort = onCallPort((port) => link.attach(port));
        const offView = bridge.onView((next) => setView(next));
        const rootPx = callWindowRootFontPx();
        applyRootFontPx(rootPx);
        bridge.ready({ rootPx });
        return () => {
            offPort();
            offView();
            audio.close();
            video.close();
            link.close();
            tones.close();
        };
    }, [bridge]);

    const remoteCanvasRef = useCallback((el: HTMLCanvasElement | null) => {
        remoteCanvasEl.current = el;
        videoRef.current?.setRemoteCanvas(el);
    }, []);

    // Our camera in its frame (a callback ref: the frame moves between the corner and the whole window)
    const selfVideoRef = useCallback((el: HTMLVideoElement | null) => {
        if (!el) return;
        if (el.srcObject !== localStream) el.srcObject = localStream;
        if (localStream) void el.play().catch(() => undefined);
    }, [localStream]);

    const phase = view?.phase;
    const isVideo = Boolean(view?.video);
    isVideoRef.current = isVideo;
    const micWanted = Boolean(view?.micWanted) && phase !== 'ended';
    const cameraWanted = isVideo && Boolean(view?.cameraOn) && phase !== undefined && LIVE_PHASES.has(phase);
    const peerCameraOff = Boolean(view?.peerCameraOff);

    // The microphone: opened when the call asks for it (our call from the start, an incoming one once accepted)
    useEffect(() => {
        const audio = audioRef.current;
        if (!bridge || !audio || !micWanted) return undefined;
        let cancelled = false;
        audio.openMic().then(
            () => {
                if (!cancelled) bridge.mediaReady();
            },
            (err) => {
                if (cancelled) return;
                const name = micErrorName(err);
                setMicError(name);
                bridge.log(`audio: micro lỗi ${micErrorDetail(err)}`);
                bridge.mediaError(name);
            },
        );
        return () => {
            cancelled = true;
        };
    }, [bridge, micWanted]);

    // The camera follows the call: a failure turns it off for the peer too, and says why
    useEffect(() => {
        const video = videoRef.current;
        if (!bridge || !video) return undefined;
        if (!cameraWanted) {
            void video.setCamera(false);
            return undefined;
        }
        let cancelled = false;
        setCameraError(null);
        video.setCamera(true).catch((err) => {
            if (cancelled) return;
            const name = cameraErrorName(err);
            setCameraError(name);
            bridge.log(`video: camera lỗi ${name}`);
            bridge.setCamera(false);
        });
        return () => {
            cancelled = true;
        };
    }, [bridge, cameraWanted]);

    useEffect(() => {
        const audio = audioRef.current;
        if (!view) return;
        audio?.setSending(view.phase === 'connecting' || view.phase === 'connected');
        audio?.setMuted(view.muted);
        videoRef.current?.setSending(view.video && view.phase === 'connected');
    }, [view]);

    // The peer turned its camera back on: wait for its new picture (and ask for a key frame)
    const peerCameraWasOff = useRef(false);
    useEffect(() => {
        if (peerCameraWasOff.current && !peerCameraOff) videoRef.current?.rearmRemote();
        peerCameraWasOff.current = peerCameraOff;
    }, [peerCameraOff]);

    // Call recording: channel 0 = microphone, channel 1 = the peer. Chunks stream to main so the file survives a crash.
    const startRecording = useCallback(async () => {
        const audio = audioRef.current;
        if (!audio || !bridge || recordingRef.current || recordBusyRef.current) return;
        recordBusyRef.current = true;
        setRecordError(null);
        try {
            const startedAt = Date.now();
            const ok = await audio.startRecording((chunk) => bridge.recordingChunk(chunk));
            if (!ok) {
                setRecordError(tr('Không ghi âm được cuộc gọi'));
                return;
            }
            recordingRef.current = true;
            setRecording(true);
            setRecordingStartedAt(startedAt);
            bridge.recordingStart({ startedAt });
        } finally {
            recordBusyRef.current = false;
        }
    }, [bridge]);

    const stopRecording = useCallback(async () => {
        const audio = audioRef.current;
        if (!audio || !bridge || !recordingRef.current) return;
        recordingRef.current = false;
        setRecording(false);
        const info = await audio.stopRecording();
        if (info) bridge.recordingStop({ durationMs: info.durationMs });
    }, [bridge]);

    // Auto recording (Cài đặt → Hội thoại → Cuộc gọi) starts once the call connects; a manual stop is not undone.
    const autoRecord = Boolean(view?.recording?.auto);
    useEffect(() => {
        if (phase !== 'connected' || !autoRecord || autoRecordedRef.current) return;
        autoRecordedRef.current = true;
        void startRecording();
    }, [phase, autoRecord, startRecording]);

    // Ringtone selected in Settings → Cuộc gọi (built-in pattern or a custom file on this machine).
    useEffect(() => {
        tonesRef.current?.setRingtone(view?.ringtone ?? null);
    }, [view?.ringtone?.id, view?.ringtone?.src]);

    // Tones, and the end of the call: release the microphone and the camera
    useEffect(() => {
        const tones = tonesRef.current;
        setBusyAction(null);
        if (!tones || !phase) return;
        if (phase === 'incoming') tones.play('ringtone');
        else if (phase === 'ringing') tones.play('ringback');
        else if (phase === 'ended') {
            setNow(Date.now());
            tones.endTone();
            const audio = audioRef.current;
            const video = videoRef.current;
            if (video) {
                if (isVideoRef.current) {
                    const s = video.stats();
                    bridge?.log(`video: gửi ${s.sent} khung (${s.keys} khung khoá), hiện ${s.received} khung, lỗi giải mã ${s.decodeErrors}`);
                }
                video.close();
            }
            // A recording still open must send its last chunk before the audio graph / the window goes away.
            void (async () => {
                if (recordingRef.current) await stopRecording();
                if (audio) {
                    const s = audio.stats();
                    bridge?.log(`audio: gửi ${s.sent} khung, phát ${s.played} khung, lỗi giải mã ${s.decodeErrors}`);
                    audio.close();
                }
            })();
        } else tones.play(null);
    }, [phase, bridge, stopRecording]);

    useEffect(() => {
        if (phase !== 'connected') return undefined;
        setNow(Date.now());
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [phase]);

    const peerName = view?.peerName || '';
    useEffect(() => {
        document.title = peerName ? `${peerName} - ${tr('Cuộc gọi Zalo')}` : tr('Cuộc gọi Zalo');
    }, [peerName]);

    if (!bridge) {
        return <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">{tr('Không mở được cuộc gọi')}</div>;
    }

    const act = (name: string, fn: () => void) => () => {
        if (busyAction) return;
        setBusyAction(name);
        fn();
    };
    const toggleMute = () => {
        if (!view) return;
        const next = !view.muted;
        audioRef.current?.setMuted(next);
        bridge.setMuted(next);
    };
    const toggleCamera = () => {
        if (!view) return;
        bridge.setCamera(!view.cameraOn);
    };

    const ended = phase === 'ended';
    const live = Boolean(phase && LIVE_PHASES.has(phase));
    const connectedFor = view?.connectedAt && ended ? formatDuration(now - view.connectedAt) : '';
    const pulse = phase === 'incoming' || phase === 'ringing' || phase === 'calling';
    const showRemote = isVideo && remotePicture && !peerCameraOff && phase === 'connected';
    const showSelf = isVideo && Boolean(localStream) && live;
    const overVideo = showRemote || showSelf;
    const status = view ? (ended ? endText(view, micError) : statusText(view, now)) : tr('Đang mở cuộc gọi…');
    const incomingVideo = phase === 'incoming' && isVideo;
    const showRecordButton = phase === 'connected' && live && Boolean(view);
    const baseButtonCount = phase === 'incoming' ? (isVideo ? 3 : 2) : live ? (isVideo ? 3 : 2) : 1;
    const buttonCount = baseButtonCount + (showRecordButton ? 1 : 0);
    const compactButtons = buttonCount > 3;

    // Corner notification: a small Zalo-like incoming card (answer / decline directly from the corner of the screen).
    if (mini) {
        return (
            <div
                className="flex h-full w-full select-none items-center justify-center bg-background p-1.5 text-foreground"
                style={{ WebkitAppRegion: 'drag' } as unknown as React.CSSProperties}
            >
                <div className="flex w-full max-w-full flex-col gap-1.5 rounded-xl border border-border bg-card px-3 py-2 shadow-lg">
                    <div className="flex min-w-0 items-center gap-2.5">
                        <MiniAvatar name={peerName} src={view?.peerAvatar || ''} pulse={pulse} />
                        <div className="min-w-0 flex-1">
                            <div className="truncate text-sm font-semibold">{peerName || tr('Cuộc gọi Zalo')}</div>
                            <div className="truncate text-xs text-muted-foreground">
                                {phase === 'incoming' ? (isVideo ? tr('Cuộc gọi video đến') : tr('Cuộc gọi thoại đến')) : status}
                            </div>
                            {view?.accountName && (
                                <div className="truncate text-10 text-muted-foreground">{tr('Qua tài khoản {{name}}', { name: view.accountName })}</div>
                            )}
                        </div>
                    </div>
                    <div className="flex items-center justify-end gap-1.5" style={{ WebkitAppRegion: 'no-drag' } as unknown as React.CSSProperties}>
                        {phase === 'incoming' && view ? (
                            <>
                                <button
                                    type="button"
                                    disabled={Boolean(busyAction)}
                                    onClick={act('decline', () => bridge.decline())}
                                    className="press inline-flex h-8 items-center gap-1 rounded-full bg-destructive px-3 text-xs font-medium text-destructive-foreground hover:bg-destructive/90 disabled:opacity-60"
                                >
                                    <PhoneOffIcon className="size-3.5" />
                                    {tr('Từ chối')}
                                </button>
                                {isVideo && (
                                    <button
                                        type="button"
                                        disabled={Boolean(busyAction)}
                                        onClick={act('accept', () => bridge.accept({ camera: false }))}
                                        className="press inline-flex h-8 items-center gap-1 rounded-full bg-muted px-3 text-xs font-medium text-foreground hover:bg-accent disabled:opacity-60"
                                    >
                                        <PhoneIcon className="size-3.5" />
                                        {tr('Chỉ thoại')}
                                    </button>
                                )}
                                <button
                                    type="button"
                                    disabled={Boolean(busyAction)}
                                    onClick={act('accept', () => bridge.accept({ camera: isVideo }))}
                                    className="press inline-flex h-8 items-center gap-1 rounded-full bg-success px-3 text-xs font-medium text-white hover:bg-success/90 disabled:opacity-60"
                                >
                                    {isVideo ? <VideoIcon className="size-3.5" /> : <PhoneIcon className="size-3.5" />}
                                    {tr('Nghe máy')}
                                </button>
                            </>
                        ) : ended ? (
                            <Button variant="secondary" onClick={() => bridge.close()}>{tr('Đóng')}</Button>
                        ) : null}
                    </div>
                </div>
            </div>
        );
    }

    const chips = (
        <>
            {view?.peerMuted && phase === 'connected' && (
                <Chip overVideo={overVideo}>
                    <MicOffIcon className="size-3.5" />
                    {tr('Bên kia đã tắt micro')}
                </Chip>
            )}
            {isVideo && peerCameraOff && phase === 'connected' && (
                <Chip overVideo={overVideo}>
                    <VideoOffIcon className="size-3.5" />
                    {tr('Bên kia đã tắt camera')}
                </Chip>
            )}
            {isVideo && cameraError && live && !view?.cameraOn && (
                <Chip overVideo={overVideo}>
                    <VideoOffIcon className="size-3.5" />
                    {cameraErrorText(cameraError)}
                </Chip>
            )}
            {phase === 'connected' && recording && (
                <Chip overVideo={overVideo}>
                    <span aria-hidden className="size-2 rounded-full bg-red-500 motion-safe:animate-pulse" />
                    <span className="tabular-nums">{tr('Đang ghi')} {formatDuration(now - recordingStartedAt)}</span>
                </Chip>
            )}
            {recordError && live && (
                <Chip overVideo={overVideo}>
                    {recordError}
                </Chip>
            )}
        </>
    );

    return (
        <div className="relative flex h-full select-none flex-col items-center overflow-hidden bg-background px-6 pb-8 pt-8 text-foreground">
            {isVideo && (
                <canvas
                    ref={remoteCanvasRef}
                    aria-hidden
                    className={cn('absolute inset-0 size-full bg-black object-contain', !showRemote && 'invisible')}
                />
            )}
            {showSelf && (
                <div
                    className={cn(
                        'overflow-hidden bg-black',
                        showRemote ? 'absolute right-3 top-3 z-10 aspect-[3/4] w-28 rounded-xl shadow-lg ring-1 ring-white/20' : 'absolute inset-0',
                    )}
                >
                    <video ref={selfVideoRef} muted playsInline autoPlay aria-label={tr('Camera của bạn')} className="size-full -scale-x-100 object-cover" />
                    {!showRemote && <div aria-hidden className="absolute inset-0 bg-black/45" />}
                </div>
            )}
            {showRemote && (
                <>
                    <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-32 bg-gradient-to-b from-black/70 to-transparent" />
                    <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-48 bg-gradient-to-t from-black/70 to-transparent" />
                </>
            )}

            <div className={cn('relative min-h-5 max-w-full truncate text-13', overVideo ? 'text-white/80' : 'text-muted-foreground', showRemote && 'self-start pr-28')}>
                {view?.accountName ? tr('Qua tài khoản {{name}}', { name: view.accountName }) : ''}
            </div>

            {showRemote ? (
                <div className="relative mt-1 flex w-full min-w-0 flex-1 flex-col items-start gap-2 pr-28">
                    <div className="w-full min-w-0">
                        <div className="truncate text-base font-semibold text-white drop-shadow">{peerName || tr('Cuộc gọi Zalo')}</div>
                        <div className="text-sm tabular-nums text-white/90 drop-shadow" aria-live="polite">{status}</div>
                    </div>
                    {chips}
                </div>
            ) : (
                <div className="relative flex w-full min-w-0 flex-1 flex-col items-center justify-center gap-4">
                    <PeerAvatar name={peerName} src={view?.peerAvatar || ''} pulse={pulse} />
                    <div className="w-full min-w-0 text-center">
                        <div className={cn('truncate text-xl font-semibold', overVideo && 'text-white drop-shadow')}>{peerName || tr('Cuộc gọi Zalo')}</div>
                        <div
                            className={cn(
                                'mt-1 text-sm',
                                overVideo ? 'text-white/90 drop-shadow' : 'text-muted-foreground',
                                phase === 'connected' && 'tabular-nums',
                                phase === 'connected' && !overVideo && 'text-foreground',
                            )}
                            aria-live="polite"
                        >
                            {status}
                        </div>
                        {connectedFor && (
                            <div className="mt-1 text-13 tabular-nums text-muted-foreground">{tr('Thời lượng {{time}}', { time: connectedFor })}</div>
                        )}
                    </div>
                    {chips}
                </div>
            )}

            <div className={cn('relative flex min-h-24 items-start justify-center', buttonCount > 3 ? 'gap-3' : buttonCount > 2 ? 'gap-5' : 'gap-10')}>
                {phase === 'incoming' && view && (
                    <>
                        <RoundButton compact={compactButtons} label={tr('Từ chối')} tone="danger" disabled={Boolean(busyAction)} onClick={act('decline', () => bridge.decline())}>
                            <PhoneOffIcon className="size-6" />
                        </RoundButton>
                        {incomingVideo ? (
                            <>
                                <RoundButton compact={compactButtons} label={tr('Chỉ thoại')} tone="neutral" disabled={Boolean(busyAction)} onClick={act('accept', () => bridge.accept({ camera: false }))}>
                                    <PhoneIcon className="size-6" />
                                </RoundButton>
                                <RoundButton compact={compactButtons} label={tr('Nghe máy')} tone="success" disabled={Boolean(busyAction)} onClick={act('accept', () => bridge.accept({ camera: true }))}>
                                    <VideoIcon className="size-6" />
                                </RoundButton>
                            </>
                        ) : (
                            <RoundButton compact={compactButtons} label={tr('Nghe máy')} tone="success" disabled={Boolean(busyAction)} onClick={act('accept', () => bridge.accept())}>
                                <PhoneIcon className="size-6" />
                            </RoundButton>
                        )}
                    </>
                )}
                {live && view && (
                    <>
                        <RoundButton
                            compact={compactButtons}
                            label={view.muted ? tr('Bật micro') : tr('Tắt micro')}
                            tone={view.muted ? 'on' : 'neutral'}
                            pressed={view.muted}
                            overVideo={overVideo}
                            onClick={toggleMute}
                        >
                            {view.muted ? <MicOffIcon className="size-6" /> : <MicIcon className="size-6" />}
                        </RoundButton>
                        {isVideo && (
                            <RoundButton
                                compact={compactButtons}
                                label={view.cameraOn ? tr('Tắt camera') : tr('Bật camera')}
                                tone={view.cameraOn ? 'neutral' : 'on'}
                                pressed={!view.cameraOn}
                                overVideo={overVideo}
                                onClick={toggleCamera}
                            >
                                {view.cameraOn ? <VideoIcon className="size-6" /> : <VideoOffIcon className="size-6" />}
                            </RoundButton>
                        )}
                        {showRecordButton && (
                            <RoundButton
                                compact={compactButtons}
                                label={recording ? tr('Dừng ghi âm') : tr('Ghi âm')}
                                tone={recording ? 'danger' : 'neutral'}
                                pressed={recording}
                                overVideo={overVideo}
                                onClick={() => { void (recording ? stopRecording() : startRecording()); }}
                            >
                                {recording ? (
                                    <span aria-hidden className="size-5 rounded-[0.2rem] bg-current" />
                                ) : (
                                    <span aria-hidden className="flex size-5 items-center justify-center rounded-full border-2 border-current">
                                        <span className="size-2.5 rounded-full bg-red-500" />
                                    </span>
                                )}
                            </RoundButton>
                        )}
                        <RoundButton compact={compactButtons} label={tr('Kết thúc')} tone="danger" overVideo={overVideo} disabled={busyAction === 'hangup'} onClick={act('hangup', () => bridge.hangup())}>
                            <PhoneOffIcon className="size-6" />
                        </RoundButton>
                    </>
                )}
                {ended && (
                    <Button variant="secondary" onClick={() => bridge.close()}>
                        {tr('Đóng')}
                    </Button>
                )}
            </div>
        </div>
    );
}
