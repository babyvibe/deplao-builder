/**
 * Photos and videos of a Facebook Page message that need their own look: several of them in one message (album), and a video that
 * is not on this machine yet. One photo is drawn by the shared MediaBubble, a video that is here by FBVideoThumb.
 *
 * A photo shows the saved copy, else Facebook's link. The links run out: then the file is downloaded once by itself (the main
 * process asks Facebook for a new link), after that on a click.
 */
import React from 'react';
import { rem } from '@/lib/app/uiScale';
import { downloadFbpFile, fbpFiles, fbpPhotos, oneFileOf, pictureSources, type FbpFile } from '@/lib/facebookPage/fbpFiles';
import { toLocalMediaUrl } from '@/lib/media/localMedia';
import type { MediaViewerImage } from '../media/MediaViewer';
import { DownloadProgressRing } from '../media/MediaDownloadProgress';
import { fitVideoBox } from '../media/FBVideoThumb';
import { MediaTimeBadge, TextWithInlineTime } from '../messages/MessageTime';
import { ExpiredMediaPlaceholder, isMediaExpired } from '../zalo/messages/ZaloMediaExpiry';
import { formatVideoBytes, formatVideoDuration, useBubbleSurface } from '../messages/ChatWindowBubbles';
import { tr } from '../../../../shared/i18n';

/** Brings one file here; `fetchFile` returns its path, '' when it cannot be had. */
function useFile(msg: any, file: FbpFile) {
  const [state, setState] = React.useState<'idle' | 'busy' | 'failed'>('idle');
  const fetchFile = async (): Promise<string> => {
    if (state === 'busy') return '';
    setState('busy');
    const result = await downloadFbpFile(msg, file.index);
    const path = 'path' in result ? result.path : '';
    setState(path ? 'idle' : 'failed');
    return path;
  };
  return { busy: state === 'busy', failed: state === 'failed', fetchFile };
}

function PlayMark({ busy, small = false }: { busy: boolean; small?: boolean }) {
  return (
    <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
      {busy && !small ? <DownloadProgressRing fraction={null} /> : (
        <span className={`flex items-center justify-center rounded-full bg-black/55 text-white-important ${small ? 'size-9' : 'size-14 shadow-lg'}`}>
          {busy
            ? <svg className="size-5 animate-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden><path d="M21 12a9 9 0 1 1-6.2-8.6" /></svg>
            : <svg className={small ? 'size-5' : 'size-6'} viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d="M8 5v14l11-7z" /></svg>}
        </span>
      )}
    </span>
  );
}

const MARK = 'rounded bg-black/55 px-1.5 py-0.5 text-11 font-medium leading-none text-white-important';

function AlbumTile({ msg, file, onOpen, onPlay }: { msg: any; file: FbpFile; onOpen?: () => void; onPlay?: (video: any) => void }) {
  const { busy, failed, fetchFile } = useFile(msg, file);
  const [broken, setBroken] = React.useState<string[]>([]);
  const src = pictureSources(file).find((s) => !broken.includes(s)) ?? '';

  const bring = async () => {
    const path = await fetchFile();
    if (path) setBroken([]);
    return path;
  };
  const asked = React.useRef(false);
  const lost = !src && !file.moving && !isMediaExpired(msg);
  React.useEffect(() => {
    if (!lost || asked.current) return;
    asked.current = true;
    void bring();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lost]);

  const press = async () => {
    if (!file.moving) {
      if (src) onOpen?.();
      else void bring();
      return;
    }
    const path = file.localPath || await bring();
    if (path) onPlay?.(oneFileOf(msg, file, path));
  };

  return (
    <button type="button" onClick={onOpen ? () => void press() : undefined} data-file-index={file.index}
      title={failed ? tr('Không tải được — bấm để thử lại') : file.moving ? tr('Phát video') : undefined}
      className="relative h-full min-w-0 flex-1 overflow-hidden bg-foreground/10">
      {src ? (
        <img src={src} alt="" loading="lazy" decoding="async" onError={() => setBroken((list) => [...list, src])}
          className="absolute inset-0 size-full object-cover transition-opacity hover:opacity-90" />
      ) : !file.moving && (
        <span className="absolute inset-0 flex items-center justify-center px-1 text-center text-10 text-muted-foreground">
          {busy ? tr('Đang tải…') : tr('Không tải được ảnh')}
        </span>
      )}
      {file.moving && <PlayMark busy={busy} small />}
      {file.durationSec > 0 && <span className={`absolute bottom-1.5 left-1.5 ${MARK}`}>{formatVideoDuration(file.durationSec)}</span>}
    </button>
  );
}

const ROW_HEIGHT = ['h-44', 'h-40', 'h-28']; // rows of 1, 2, 3

/** `onOpenImages` / `onPlayVideo` missing = the messages are being selected: a click belongs to the row. */
export function FbpAlbumBubble({ msg, files, isSent, caption, onOpenImages, onPlayVideo }: {
  msg: any; files: FbpFile[]; isSent: boolean; caption?: React.ReactNode;
  onOpenImages?: (images: MediaViewerImage[], index: number) => void; onPlayVideo?: (video: any) => void;
}) {
  const surface = useBubbleSurface(isSent);
  const perRow = files.length === 2 || files.length === 4 ? 2 : 3;
  const rows: FbpFile[][] = [];
  for (let i = 0; i < files.length; i += perRow) rows.push(files.slice(i, i + perRow));

  const open = onOpenImages && ((file: FbpFile) => {
    const photos = fbpPhotos(msg);
    onOpenImages(photos, photos.findIndex((p) => p.fileIndex === file.index));
  });

  return (
    <div className={`w-72 max-w-full overflow-hidden ${caption ? `rounded-lg ${surface}` : 'rounded-xl'}`}>
      <div className="relative flex flex-col gap-0.5">
        {rows.map((row) => (
          <div key={row[0].index} className={`flex gap-0.5 ${ROW_HEIGHT[row.length - 1]}`}>
            {row.map((file) => <AlbumTile key={file.index} msg={msg} file={file} onOpen={open && (() => open(file))} onPlay={onPlayVideo} />)}
          </div>
        ))}
        {!caption && <MediaTimeBadge timestamp={msg.timestamp} />}
      </div>
      {caption && <TextWithInlineTime timestamp={msg.timestamp} className="px-3 py-2 text-sm whitespace-pre-wrap break-words">{caption}</TextWithInlineTime>}
    </div>
  );
}

/**
 * A video with only its cover here: a click brings it and opens the player. A GIF comes by itself and is played where it stands.
 * `onReady` gets the path of the copy, for a place that does not follow the chat store.
 */
export function FbpVideoPending({ msg, file, onPlay, onReady }: { msg: any; file: FbpFile; onPlay?: (video: any) => void; onReady?: (path: string) => void }) {
  const { busy, failed, fetchFile } = useFile(msg, file);
  const [coverBroken, setCoverBroken] = React.useState(false);
  const expired = isMediaExpired(msg);
  const isGif = file.type === 'gif';
  const bring = async () => {
    const path = await fetchFile();
    if (path) onReady?.(path);
    return path;
  };
  React.useEffect(() => {
    if (isGif && !expired) void bring();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (expired) return <ExpiredMediaPlaceholder kind="video" channel={msg.channel} onRetry={() => void bring()} retrying={busy} />;
  const box = fitVideoBox(file.width && file.height ? { w: file.width, h: file.height } : null);
  const play = async () => {
    const path = await bring();
    if (path && !isGif) onPlay?.(oneFileOf(msg, file, path));
  };
  const size = file.size > 0 ? formatVideoBytes(file.size) : '';
  return (
    <button type="button" onClick={() => void play()} title={busy ? tr('Đang tải video — xem được khi tải xong') : tr('Tải và phát video')}
      className={`relative block overflow-hidden rounded-xl bg-black ring-1 ring-black/[0.12] ${busy ? 'cursor-progress' : ''}`}
      style={{ width: rem(box.width), height: rem(box.height), maxWidth: '100%' }}>
      {file.previewUrl && !coverBroken && <img src={file.previewUrl} alt="" onError={() => setCoverBroken(true)} className="absolute inset-0 size-full object-cover" />}
      <PlayMark busy={busy} />
      <span className="absolute bottom-2 left-2 flex items-center gap-1.5">
        {file.durationSec > 0 && <span className={MARK}>{formatVideoDuration(file.durationSec)}</span>}
        {(size || busy) && <span className={MARK}>{busy ? tr('Đang tải…') : size}</span>}
      </span>
      {failed && !busy && <span className="absolute inset-x-2 top-2 rounded bg-black/65 px-2 py-1 text-center text-11 text-white-important">{tr('Không tải được video — bấm để thử lại')}</span>}
    </button>
  );
}

/** The video of a message in the small chat window (QuickChatModal): it plays where it stands. */
export function FbpInlineVideo({ msg }: { msg: any }) {
  const [path, setPath] = React.useState('');
  const file = fbpFiles(msg).find((f) => f.moving);
  if (!file) return null;
  const isGif = file.type === 'gif';
  const source = path || (isGif ? file.localPath : '');
  if (!source) return <FbpVideoPending msg={msg} file={file} onReady={setPath} />;
  return (
    <video src={toLocalMediaUrl(source)} poster={file.previewUrl || undefined} controls={!isGif} loop={isGif} muted={isGif} autoPlay playsInline
      className="max-h-[25rem] w-[17.5rem] max-w-full rounded-xl bg-black object-contain" />
  );
}
