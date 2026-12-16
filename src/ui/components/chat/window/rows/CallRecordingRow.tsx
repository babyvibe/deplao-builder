/**
 * A local call recording row (msg_type = call.recording): a system-style card in the middle of the conversation with a
 * play button, download / open folder / delete. It is never sent to Zalo, so the card says only this app can
 * see it. The recording file lives under media/<account>/calls/ on the machine that took the call.
 */
import React from 'react';
import { tr } from '../../../../../shared/i18n';
import { CALL_RECORDING_MSG_TYPE } from '../../../../../shared/zalo/zaloCallRecording';
import ipc from '@/lib/ipc';
import { toLocalMediaUrl } from '@/lib/media/localMedia';
import { ensureMediaLocal } from '@/lib/media/employeeMediaSync';
import { useAppStore } from '@/store/app/appStore';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { DownloadIcon, FolderIcon, PauseIcon, PlayIcon, TrashIcon, PhoneIcon, VideoIcon } from '@/components/common/icons';

function formatDuration(seconds: number): string {
    const s = Math.max(0, Math.floor(seconds));
    const m = Math.floor(s / 60);
    return `${m}:${String(s % 60).padStart(2, '0')}`;
}

export function CallRecordingRow({ msg }: { msg: any }) {
    const [playing, setPlaying] = React.useState(false);
    const [current, setCurrent] = React.useState(0);
    const [duration, setDuration] = React.useState(0);
    const audioRef = React.useRef<HTMLAudioElement | null>(null);
    const notify = useAppStore((s) => s.showNotification);

    const { content, localPath, callType, callRole } = React.useMemo(() => {
        let parsed: any = {};
        try { parsed = typeof msg.content === 'string' ? JSON.parse(msg.content || '{}') : (msg.content || {}); } catch { parsed = {}; }
        let lp: any = {};
        try { lp = typeof msg.local_paths === 'string' ? JSON.parse(msg.local_paths || '{}') : (msg.local_paths || {}); } catch { lp = {}; }
        return {
            content: parsed,
            localPath: String(lp.main || lp.file || lp.voice || ''),
            callType: parsed.video ? 'video' : 'voice',
            callRole: parsed.role === 'caller' ? 'caller' : 'callee',
        };
    }, [msg.content, msg.local_paths]);

    const src = localPath ? toLocalMediaUrl(localPath, msg.owner_zalo_id) : '';
    const fallbackDuration = Number(content.durationSec) || 0;
    const shownDuration = duration > 0 ? duration : fallbackDuration;
    const title = callType === 'video' ? tr('Ghi âm cuộc gọi video') : tr('Ghi âm cuộc gọi thoại');
    const direction = callRole === 'caller' ? tr('Cuộc gọi đi') : tr('Cuộc gọi đến');

    const togglePlay = () => {
        const audio = audioRef.current;
        if (!audio) return;
        if (playing) {
            audio.pause();
            setPlaying(false);
        } else {
            audio.play().then(() => setPlaying(true)).catch(() => notify(tr('Không phát được tệp ghi âm'), 'error'));
        }
    };

    const seek = (e: React.MouseEvent<HTMLDivElement>) => {
        const audio = audioRef.current;
        if (!audio || !audio.duration || !isFinite(audio.duration)) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        audio.currentTime = pct * audio.duration;
        setCurrent(audio.currentTime);
    };

    const download = async () => {
        if (!localPath) return;
        try {
            const res = await ipc.file?.saveAs({
                localPath: localPath || undefined,
                remoteUrl: src || undefined,
                defaultName: `call-recording-${content.callId || msg.msg_id}.webm`,
            });
            if (res?.canceled) return;
            if (res?.success) notify(tr('Đã lưu file thành công'), 'success');
            else notify(tr('Lỗi lưu file: {{v1}}', { v1: res?.error || '' }), 'error');
        } catch (err: any) {
            notify(tr('Lỗi: {{message}}', { message: err?.message || '' }), 'error');
        }
    };

    const openFolder = async () => {
        if (!localPath) return;
        try {
            const mode = useEmployeeStore.getState().mode;
            if (mode === 'employee') {
                const bossUrl = toLocalMediaUrl(localPath, msg.owner_zalo_id);
                if (bossUrl) {
                    const { localPath: cachedPath } = await ensureMediaLocal(bossUrl, 'file');
                    if (cachedPath) { await ipc.file?.showItemInFolder(cachedPath); return; }
                }
            }
            await ipc.file?.showItemInFolder(localPath);
        } catch (err: any) {
            notify(tr('Lỗi: {{message}}', { message: err?.message || '' }), 'error');
        }
    };

    const remove = async () => {
        if (!window.confirm(tr('Xoá bản ghi âm này? Tệp ghi âm trên máy cũng sẽ bị xoá.'))) return;
        try {
            const res = await ipc.zaloCall?.deleteRecording?.({
                zaloId: String(msg.owner_zalo_id || ''), threadId: String(msg.thread_id || ''), msgId: String(msg.msg_id || ''),
            });
            if (!res?.success) notify(res?.error || tr('Không xoá được bản ghi âm'), 'error');
        } catch (err: any) {
            notify(tr('Lỗi: {{message}}', { message: err?.message || '' }), 'error');
        }
    };

    return (
        <div className="my-2 flex justify-center px-4">
            <div className="w-full max-w-md rounded-xl border border-border bg-card px-3 py-2.5 text-left shadow-sm">
                <div className="flex items-start gap-2.5">
                    <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-foreground/5 text-muted-foreground">
                        {callType === 'video' ? <VideoIcon className="size-4" /> : <PhoneIcon className="size-4" />}
                    </div>
                    <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-foreground">{title}</p>
                        <p className="mt-0.5 text-11 text-muted-foreground">{direction} · {formatDuration(shownDuration)}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                        <button type="button" aria-label={tr('Tải bản ghi âm về máy')} title={tr('Tải về')} disabled={!src}
                            onClick={() => { void download(); }} className="press flex size-8 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:opacity-40">
                            <DownloadIcon className="size-4" />
                        </button>
                        {localPath && (
                            <button type="button" aria-label={tr('Mở thư mục')} title={tr('Mở thư mục')}
                                onClick={() => { void openFolder(); }} className="press flex size-8 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/5 hover:text-foreground">
                                <FolderIcon className="size-4" />
                            </button>
                        )}
                        <button type="button" aria-label={tr('Xoá bản ghi âm')} title={tr('Xoá')}
                            onClick={() => { void remove(); }} className="press flex size-8 items-center justify-center rounded-full text-muted-foreground hover:bg-destructive/10 hover:text-destructive">
                            <TrashIcon className="size-4" />
                        </button>
                    </div>
                </div>
                <audio
                    ref={audioRef}
                    src={src}
                    preload="metadata"
                    onLoadedMetadata={(e) => { const d = (e.target as HTMLAudioElement).duration; if (d && isFinite(d)) setDuration(d); }}
                    onTimeUpdate={(e) => setCurrent((e.target as HTMLAudioElement).currentTime || 0)}
                    onEnded={() => { setPlaying(false); setCurrent(0); }}
                />
                <div className="mt-2 flex items-center gap-2">
                    <button type="button" aria-label={playing ? tr('Dừng') : tr('Nghe bản ghi âm')}
                        onClick={togglePlay} disabled={!src}
                        className="press flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground hover:bg-primary-hover disabled:opacity-40">
                        {playing ? <PauseIcon className="size-4" /> : <PlayIcon className="size-4" />}
                    </button>
                    <div className="min-w-0 flex-1">
                        <div role="slider" aria-label={tr('Tiến độ bản ghi âm')} onClick={seek}
                            className="relative h-1.5 w-full cursor-pointer rounded-full bg-foreground/10">
                            <div className="absolute left-0 top-0 h-full rounded-full bg-primary"
                                style={{ width: `${shownDuration > 0 ? Math.min(100, (current / shownDuration) * 100) : 0}%` }} />
                        </div>
                        <div className="mt-0.5 flex justify-between text-10 tabular-nums text-muted-foreground">
                            <span>{formatDuration(current)}</span>
                            <span>{formatDuration(shownDuration)}</span>
                        </div>
                    </div>
                </div>
                <div className="mt-2">
                    <p className="text-10 text-muted-foreground">{tr('Chỉ mình bạn xem được vì là tin hệ thống')}</p>
                </div>
            </div>
        </div>
    );
}

/** Type guard used by the row renderer / context menu. */
export function isCallRecordingMessage(msg: any): boolean {
    return msg?.msg_type === CALL_RECORDING_MSG_TYPE;
}
