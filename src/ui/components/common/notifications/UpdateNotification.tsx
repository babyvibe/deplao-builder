import { useEffect, useState, type ReactNode } from 'react';
import { useUpdateStore, type ProgressInfo, type UpdateError, type UpdateInfo } from '@/store/app/updateStore';
import { formatNumber, tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { cn } from '@/lib/cn';
import { githubLatestDownloadUrl, githubReleaseTagUrl } from '@/lib/app/appLinks';
import { loadReleaseNotes, type ReleaseNote } from '@/lib/app/releaseNotes';
import { AlertIcon, CheckCircleIcon } from '@/components/common/icons';
import {
  Button, buttonVariants, Dialog, DialogBody, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui';
import deplaoLogo from '../../../../../resources/icons/icon_128.png';
import { releaseDate, ReleaseNotes } from './ReleaseNotes';

/** No news for this long: the download hangs, or the installer never closed the app. macOS takes up to a minute to unpack and check. */
const NO_NEWS_MS = { downloading: 45_000, installing: 180_000 };
const APP_VERSION: string = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '?';

/** The update window: which version on top, what is new in the middle, where the update stands and the buttons at the bottom. */
export function UpdateNotification() {
  useUpdateEvents();
  const { status, updateInfo, showPopup, dismiss } = useUpdateStore();
  const notes = useReleaseNotes(updateInfo, showPopup);
  if (!updateInfo) return null;

  const { version } = updateInfo;
  const busy = status === 'downloading' || status === 'installing';
  const publishedAt = notes?.find((note) => note.version === version)?.publishedAt;

  return (
    <Dialog
      open={showPopup}
      onOpenChange={(next) => { if (!next && !busy) dismiss(); }}
      size="xl"
      // As tall as it may get while the notes load, so that it does not grow when they arrive. The window itself only
      // scrolls when large text leaves the notes less than their smallest height.
      className={cn('max-h-[min(52rem,90vh)] overflow-y-auto', !notes && 'h-full')}
    >
      <DialogHeader className="items-center border-b border-border pb-5">
        <img src={deplaoLogo} alt="" draggable={false} className="size-11 shrink-0 select-none" />
        <div className="min-w-0 flex-1">
          <DialogTitle>{tr('Bản cập nhật mới')}</DialogTitle>
          <DialogDescription>
            {trx('Phiên bản {{APP_VERSION}} → <0>{{version}}</0>', { APP_VERSION, 0: <span className="font-semibold text-foreground" />, version })}
            {publishedAt ? <span className="whitespace-nowrap"> · {releaseDate(publishedAt)}</span> : null}
          </DialogDescription>
        </div>
        {busy ? null : <DialogClose />}
      </DialogHeader>

      {/* Takes the first focus: the arrow keys scroll it, and Enter cannot start an update that came up while typing */}
      <DialogBody data-autofocus tabIndex={0} role="region" aria-label={tr('Nội dung cập nhật')} className="min-h-20 outline-none">
        <ReleaseNotes notes={notes} version={version} />
      </DialogBody>

      <DialogFooter className="gap-x-6">
        <UpdateActions version={version} />
      </DialogFooter>
    </Dialog>
  );
}

/** The bottom bar: where the update stands on the left, what can be done about it on the right. */
function UpdateActions({ version }: { version: string }) {
  const { status, progress, error, platform, startDownload, installUpdate, dismiss } = useUpdateStore();
  const isMac = platform === 'darwin';

  if (status === 'downloading') return <DownloadProgress progress={progress} />;

  if (status === 'downloaded' || status === 'installing') {
    const installing = status === 'installing';
    return (
      <>
        <StatusText
          icon={installing ? null : <CheckCircleIcon className="size-5 text-success" />}
          title={installing ? tr('Đang cài bản mới...') : tr('Đã tải xong, sẵn sàng cài đặt')}
        >
          {isMac ? (
            // macOS gives the update up when it finds Deplao running at the moment it swaps the app
            <>
              <p>{tr('Deplao sẽ đóng khoảng một phút rồi tự mở lại. Trong lúc đó đừng tự mở Deplao, nếu không bản mới sẽ không cài được.')}</p>
              <p>{tr('Khi mở lại, macOS có thể hỏi mật khẩu của máy Mac để Deplao đọc dữ liệu đã mã hoá. Nhập mật khẩu rồi bấm "Luôn cho phép" (Always Allow).')}</p>
            </>
          ) : <p>{tr('Deplao sẽ đóng khoảng một phút rồi tự mở lại.')}</p>}
        </StatusText>
        <div className="flex flex-wrap justify-end gap-3">
          {installing ? null : <Button variant="secondary" onClick={dismiss}>{tr('Để sau')}</Button>}
          <Button loading={installing} onClick={installUpdate}>{tr('Khởi động lại & cài đặt')}</Button>
        </div>
      </>
    );
  }

  if (status === 'error') {
    const manualDownloads = isMac
      ? [
          { label: tr('Tải cho máy chip M'), href: githubLatestDownloadUrl(`Deplao-${version}-arm64.dmg`) },
          { label: tr('Tải cho máy Intel'), href: githubLatestDownloadUrl(`Deplao-${version}.dmg`) },
        ]
      : [{ label: tr('Tải thủ công'), href: githubReleaseTagUrl(version) }];
    return (
      <>
        <StatusText
          icon={<AlertIcon className="size-5 text-destructive" />}
          title={error?.reason === 'read-only'
            ? tr('Deplao đang chạy từ tệp .dmg hoặc thư mục Tải về nên không tự cập nhật được. Hãy kéo Deplao vào thư mục Ứng dụng (Applications), mở lại từ đó rồi cập nhật.')
            : tr('Chưa cập nhật được. Bạn có thể thử lại, hoặc tải bản mới về cài tay.')}
        >
          {error?.message && !error.reason ? <p className="max-h-20 overflow-y-auto break-words">{error.message}</p> : null}
        </StatusText>
        <div className="flex flex-wrap justify-end gap-3">
          {manualDownloads.map(({ label, href }) => (
            <a key={href} href={href} target="_blank" rel="noopener noreferrer" onClick={dismiss}
              className={buttonVariants({ variant: 'outline', className: 'no-underline' })}>
              {label}
            </a>
          ))}
          <Button onClick={startDownload}>{tr('Thử lại')}</Button>
        </div>
      </>
    );
  }

  return (
    <>
      <StatusText><p>{tr('Tải xong bạn mới cần khởi động lại. Dữ liệu của bạn giữ nguyên.')}</p></StatusText>
      <div className="flex flex-wrap justify-end gap-3">
        <Button variant="secondary" onClick={dismiss}>{tr('Để sau')}</Button>
        <Button onClick={startDownload}>{tr('Cập nhật ngay')}</Button>
      </div>
    </>
  );
}

/** Takes the room the buttons leave; when there is little of it, the buttons go below. */
function StatusText({ icon, title, children }: { icon?: ReactNode; title?: string; children?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-[1_1_20rem] gap-2.5">
      {icon ? <span className="shrink-0">{icon}</span> : null}
      <div className="min-w-0 space-y-1 text-13 text-muted-foreground">
        {title ? <p className="text-sm font-medium text-foreground">{title}</p> : null}
        {children}
      </div>
    </div>
  );
}

function DownloadProgress({ progress }: { progress: ProgressInfo | null }) {
  const percent = progress?.percent ?? 0;
  const megabytes = (bytes: number) => formatNumber(bytes / 1024 / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return (
    <div className="w-full space-y-2.5">
      <div className="flex flex-wrap items-baseline gap-x-3 text-sm tabular-nums">
        <span className="font-medium">{tr('Đang tải bản mới...')}</span>
        {progress ? (
          <span className="text-13 text-muted-foreground">
            {megabytes(progress.transferred)} / {megabytes(progress.total)} MB · {megabytes(progress.bytesPerSecond)} MB/s
          </span>
        ) : null}
        <span className="ml-auto font-semibold text-primary">{percent}%</span>
      </div>
      <div role="progressbar" aria-label={tr('Đang tải bản mới...')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}
        className="h-2 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-primary transition-transform duration-300 ease-linear" style={{ transform: `translateX(${percent - 100}%)` }} />
      </div>
    </div>
  );
}

/** Notes of every version the update brings, null while they load. Read once per version; a failure is tried again when the window opens. */
function useReleaseNotes(updateInfo: UpdateInfo | null, wanted: boolean): ReleaseNote[] | null {
  const [loaded, setLoaded] = useState<{ version: string; notes: ReleaseNote[] } | null>(null);
  const version = updateInfo?.version;
  const known = loaded && loaded.version === version ? loaded.notes : null;

  useEffect(() => {
    if (!wanted || !version || known?.length) return;
    let alive = true;
    void loadReleaseNotes({ current: APP_VERSION, target: version, updaterHtml: updateInfo.releaseNotes || '' })
      .then((notes) => { if (alive) setLoaded({ version, notes }); });
    return () => { alive = false; };
  }, [version, wanted]);

  return known;
}

/** What the main process reports, and giving up when it stops reporting. */
function useUpdateEvents() {
  const { status, progress, setStatus, setUpdateInfo, setProgress, setError, setShowPopup } = useUpdateStore();

  // Every progress report starts the wait again
  useEffect(() => {
    if (status !== 'downloading' && status !== 'installing') return;
    const timer = setTimeout(() => {
      setError({ message: status === 'downloading' ? tr('Tải bị gián đoạn') : tr('Đã chờ lâu mà bản mới chưa cài xong') });
      setStatus('error');
    }, NO_NEWS_MS[status]);
    return () => clearTimeout(timer);
  }, [status, progress, setError, setStatus]);

  useEffect(() => {
    const api = (window as any).electronAPI;
    if (!api?.on) return;

    // Tell the main process the renderer is ready to receive update events
    try { api.update?.rendererReady?.(); } catch {}

    const offAvailable = api.on('update:available', (info: UpdateInfo) => {
      // The regular check must not take the person out of a download, an install, or a finished download of this version
      const now = useUpdateStore.getState();
      if (now.status === 'downloading' || now.status === 'installing') return;
      if (now.status === 'downloaded' && now.updateInfo?.version === info.version) return;
      setUpdateInfo(info);
      setStatus('available');
      setError(null);
      // Automatically show the popup for a new version (same as clicking the TopBar button)
      setShowPopup(true);
    });

    const offProgress = api.on('update:progress', (p: ProgressInfo) => {
      setStatus('downloading');
      setProgress(p);
    });

    const offDownloaded = api.on('update:downloaded', (info: UpdateInfo) => {
      setStatus('downloaded');
      setUpdateInfo(info);
      setError(null);
      setProgress(null);
    });

    const offNotAvailable = api.on('update:not-available', () => {});

    const offError = api.on('update:error', (err: UpdateError) => {
      setError(err);
      setStatus('error');
    });

    return () => {
      offAvailable?.();
      offProgress?.();
      offDownloaded?.();
      offNotAvailable?.();
      offError?.();
    };
  }, [setStatus, setUpdateInfo, setProgress, setError, setShowPopup]);
}
