/**
 * Content of the Instagram messages that have their own look: shared posts / reels / stories / profiles / links (XMA cards),
 * view-once and replay photos / videos (raven), unsupported messages, and text with a forwarded or AI label.
 * MessageBubble (messages/MessageBubbles.tsx) calls this for igBubbleKind(msg) !== null; the row draws the frame and the time.
 */
import React from 'react';
import { tr } from '../../../../shared/i18n';
import ipc from '@/lib/ipc';
import { toLocalMediaUrl } from '@/lib/media/localMedia';
import { useAppStore } from '@/store/app/appStore';
import { igIpc } from '@/lib/instagram/igIpc';
import { igShareTypeLabel } from '../../../../shared/instagram/xma';
import { linkifyText } from '@/lib/chat/messages/messageParser';
import { igFailure } from './igFailure';
import { MessageButton, MessageButtonList } from '../messages/MessageButtons';
import {
  getIgShare, getIgViewOnce, igBubbleKind, isIgAi, isIgForwarded, type IgShareView, type IgViewOnceView,
} from './igMessageView';

const ICON = 'size-4 shrink-0';

const notify = (message: string, type: 'success' | 'error' | 'info' = 'info') => useAppStore.getState().showNotification(message, type);

function ForwardedLabel() {
  return (
    <p className="mb-1 flex items-center gap-1 text-11 italic opacity-70">
      <svg className="size-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="15 17 20 12 15 7" /><path d="M4 18v-2a4 4 0 014-4h12" /></svg>
      {tr('Đã chuyển tiếp')}
    </p>
  );
}

/** The share card: header (who posted), preview, caption, buttons. Reels play in the app when the media can be fetched. */
function ShareCard({ msg, share, isSelf }: { msg: any; share: IgShareView; isSelf: boolean }) {
  const [videoSrc, setVideoSrc] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [imgFailed, setImgFailed] = React.useState(false);
  const label = igShareTypeLabel(share.shareType);
  const body = share.caption || share.title || share.subtitle;
  const canPlay = share.hasVideo && (share.shareType === 'reel' || share.shareType === 'post' || share.shareType === 'story') && !share.unavailable;

  const openLink = () => { if (share.targetUrl) ipc.shell?.openExternal(share.targetUrl); };

  const play = async () => {
    setBusy(true);
    try {
      const res: any = await igIpc.fetchShareMedia({ accountId: msg.owner_zalo_id, threadId: msg.thread_id, msgId: String(msg.msg_id) });
      const error = igFailure(res);
      if (error || !(res?.localPath || res?.path)) throw new Error(error || 'no media');
      setVideoSrc(toLocalMediaUrl(res.localPath || res.path));
    } catch {
      // The resolver cannot give the file (private account, expired): the OS browser still opens the real link
      if (share.targetUrl) { notify(tr('Chưa phát được trong ứng dụng, mở bằng trình duyệt'), 'info'); openLink(); }
      else notify(tr('Không phát được video này'), 'error');
    } finally {
      setBusy(false);
    }
  };

  if (share.unavailable) {
    return (
      <div className="flex w-64 max-w-full items-center gap-2 rounded-md border border-border-strong px-3 py-2 text-sm italic opacity-80">
        <svg className={ICON} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="9" /><line x1="5.6" y1="5.6" x2="18.4" y2="18.4" /></svg>
        <span className="min-w-0">{label}: {tr('Nội dung không còn')}</span>
      </div>
    );
  }

  const ratio = share.width > 0 && share.height > 0 ? Math.min(1.5, Math.max(0.75, share.height / share.width)) : share.shareType === 'reel' || share.shareType === 'story' ? 1.4 : 1;
  const showPreview = !!share.previewUrl && !imgFailed;

  return (
    <div className="w-64 max-w-full overflow-hidden rounded-md border border-border-strong text-left" data-ig-share={share.shareType}>
      {(share.headerTitle || share.eyebrow) && (
        <div className="flex items-center gap-2 px-2.5 py-1.5">
          {share.headerIconUrl && <img src={share.headerIconUrl} alt="" referrerPolicy="no-referrer" className="size-6 shrink-0 rounded-full object-cover" loading="lazy" />}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-semibold">{share.headerTitle || share.eyebrow}</span>
            {share.headerSubtitle && <span className="block truncate text-11 opacity-70">{share.headerSubtitle}</span>}
          </span>
        </div>
      )}
      {videoSrc ? (
        <video src={videoSrc} controls autoPlay className="max-h-96 w-full bg-black object-contain" onClick={(e) => e.stopPropagation()} />
      ) : (
        <button type="button" onClick={(e) => { e.stopPropagation(); if (canPlay) void play(); else openLink(); }} disabled={busy}
          className="relative block w-full bg-foreground/10 hover:opacity-90 disabled:cursor-wait"
          style={{ aspectRatio: showPreview ? `1 / ${ratio}` : '16 / 9' }}>
          {showPreview ? (
            <img src={share.previewUrl} alt="" referrerPolicy="no-referrer" loading="lazy" className="absolute inset-0 size-full object-cover" onError={() => setImgFailed(true)} />
          ) : (
            <span className="absolute inset-0 flex items-center justify-center text-xs opacity-60">{label}</span>
          )}
          {canPlay && (
            <span className="absolute inset-0 flex items-center justify-center">
              <span className="flex size-10 items-center justify-center rounded-full bg-black/55 text-white">
                {busy
                  ? <svg className="size-5 animate-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 12a9 9 0 11-6.2-8.6" /></svg>
                  : <svg className="size-5" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>}
              </span>
            </span>
          )}
          <span className="absolute left-2 top-2 rounded-full bg-black/55 px-2 py-0.5 text-10 font-medium text-white">{label}</span>
        </button>
      )}
      {(body || share.targetUrl) && (
        <div className="px-2.5 py-1.5">
          {body && <p className="line-clamp-3 whitespace-pre-wrap break-words text-sm">{body}</p>}
          {share.title && share.caption && share.title !== share.caption && <p className="mt-0.5 line-clamp-1 text-xs opacity-80">{share.title}</p>}
          {share.targetUrl && (
            <button type="button" onClick={(e) => { e.stopPropagation(); openLink(); }} className="mt-1 text-11 font-medium text-blue-400 hover:underline">
              {tr('Mở trên Instagram')}
            </button>
          )}
        </div>
      )}
      {share.buttons.length > 0 && (
        <MessageButtonList className="pt-1.5">
          {share.buttons.map((b) => (
            <MessageButton key={b.url} tone={isSelf ? 'out' : 'in'} label={b.title || tr('Mở')} onPress={() => ipc.shell?.openExternal(b.url)} />
          ))}
        </MessageButtonList>
      )}
    </div>
  );
}

const openedKey = (msg: any) => `ig-view-once:${msg.owner_zalo_id}:${msg.thread_id}:${msg.msg_id}`;

/** View-once / replay photo or video: blurred placeholder, opened once on this device, then it stays closed (replay can reopen). */
function ViewOnceMedia({ msg, view }: { msg: any; view: IgViewOnceView }) {
  const once = view.viewMode === 'view_once';
  const [opened, setOpened] = React.useState(() => { try { return once && localStorage.getItem(openedKey(msg)) === '1'; } catch { return false; } });
  const [src, setSrc] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  const open = async () => {
    setBusy(true);
    try {
      const res: any = await igIpc.downloadMedia({ accountId: msg.owner_zalo_id, threadId: msg.thread_id, msgId: String(msg.msg_id) });
      const error = igFailure(res);
      if (error || !(res?.localPath || res?.path)) throw new Error(error || 'no media');
      setSrc(toLocalMediaUrl(res.localPath || res.path));
    } catch (e: any) {
      notify(tr('Không mở được: {{v1}}', { v1: e?.message || e }), 'error');
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    setSrc('');
    if (!once) return;
    setOpened(true);
    try { localStorage.setItem(openedKey(msg), '1'); } catch { /* storage full: the placeholder only stays closed for this session */ }
  };

  const title = view.kind === 'video' ? tr('Video xem 1 lần') : tr('Ảnh xem 1 lần');
  const replayTitle = view.kind === 'video' ? tr('Video xem lại') : tr('Ảnh xem lại');

  if (src) {
    return (
      <div className="w-64 max-w-full">
        {view.kind === 'video'
          ? <video src={src} controls autoPlay className="max-h-80 w-full rounded-md" />
          : <img src={src} alt="" className="max-h-80 w-full rounded-md object-contain" />}
        <button type="button" onClick={close} className="mt-1.5 w-full rounded-md bg-foreground/10 py-1 text-xs font-medium hover:bg-foreground/20">
          {once ? tr('Đóng, sẽ không mở lại được') : tr('Đóng')}
        </button>
      </div>
    );
  }
  const gone = view.expired || opened;
  return (
    <button type="button" disabled={gone || busy} onClick={(e) => { e.stopPropagation(); void open(); }}
      className="relative flex h-24 w-48 items-center justify-center overflow-hidden rounded-md border border-border-strong bg-foreground/10 disabled:cursor-default"
      data-ig-view-once={view.viewMode}>
      <span className="relative flex items-center gap-1.5 rounded-full bg-black/50 px-3 py-1 text-xs font-medium text-white">
        <svg className="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="9" strokeDasharray="3 3" /><text x="12" y="16" textAnchor="middle" fontSize="11" fill="currentColor" stroke="none">{once ? '1' : '2'}</text></svg>
        {view.expired ? tr('Đã hết hạn') : opened ? tr('Đã mở') : busy ? tr('Đang tải…') : once ? title : replayTitle}
      </span>
    </button>
  );
}

export default function IgMessageBubble({ msg, isSelf = msg?.is_sent === 1 }: {
  msg: any;
  isSelf?: boolean;
}) {
  const kind = igBubbleKind(msg);
  const share = React.useMemo(() => getIgShare(msg), [msg.attachments]);
  const view = React.useMemo(() => getIgViewOnce(msg), [msg.attachments]);
  if (!kind) return null;

  let body: React.ReactNode;
  switch (kind) {
    case 'share': body = share ? <ShareCard msg={msg} share={share} isSelf={isSelf} /> : <p className="text-sm italic opacity-80">{tr('Tin chưa hỗ trợ')}</p>; break;
    case 'viewOnce': body = view ? <ViewOnceMedia msg={msg} view={view} /> : null; break;
    case 'unsupported': body = <p className="text-sm italic opacity-80">{String(msg.content || tr('Tin chưa hỗ trợ'))}</p>; break;
    default:
      body = (
        <div className="whitespace-pre-wrap break-words text-sm" style={{ overflowWrap: 'break-word' }}>
          {linkifyText(String(msg.content || ''))}
          {msg.is_edited ? <span className="ml-1 text-10 opacity-60 select-none">{tr('(đã chỉnh sửa)')}</span> : null}
        </div>
      );
  }
  return (
    <div className="min-w-0 max-w-full">
      {isIgForwarded(msg) && <ForwardedLabel />}
      {isIgAi(msg) && <p className="mb-1 text-11 italic opacity-70">{tr('Trả lời từ AI')}</p>}
      {body}
    </div>
  );
}
