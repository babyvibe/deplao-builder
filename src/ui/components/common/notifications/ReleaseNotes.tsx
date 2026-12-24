import { memo } from 'react';
import DOMPurify from 'dompurify';
import { formatDate, tr, trc } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { githubReleaseTagUrl } from '@/lib/app/appLinks';
import type { ReleaseNote } from '@/lib/app/releaseNotes';
import { Badge } from '@/components/ui';

export const releaseDate = (publishedAt: string) => formatDate(publishedAt, { day: 'numeric', month: 'long', year: 'numeric' });

/**
 * What changed in every version an update brings, newest first, drawn as on the GitHub release page.
 * `notes` is null while they load and empty when they could not be read. Memoized: the window around it redraws with every
 * progress report, the notes stay as they are.
 */
export const ReleaseNotes = memo(function ReleaseNotes({ notes, version }: { notes: ReleaseNote[] | null; version: string }) {
  if (!notes) return <NotesSkeleton />;
  if (!notes.length) {
    return (
      <p className="text-sm text-muted-foreground">
        {trx('Chưa tải được nội dung cập nhật. <0>Xem trên GitHub</0>', {
          0: <a href={githubReleaseTagUrl(version)} target="_blank" rel="noopener noreferrer" className="text-primary underline underline-offset-4" />,
        })}
      </p>
    );
  }
  return (
    <div className="space-y-12">
      {notes.map((note, index) => (
        <section key={note.version}>
          {/* A single version is already named at the top of the window. -top-6: Chrome measures from inside the padding of the
              scrolling box (pt-6), and text would show above the heading */}
          {notes.length > 1 ? (
            <h3 className="sticky -top-6 -mt-3 mb-5 flex flex-wrap items-center gap-x-3 border-b border-border bg-popover py-3 text-2xl font-semibold">
              v{note.version}
              {index === 0 ? <Badge variant="success">{trc('bản phát hành', 'Mới nhất')}</Badge> : null}
              {note.publishedAt ? <time className="ml-auto text-13 font-normal text-muted-foreground">{releaseDate(note.publishedAt)}</time> : null}
            </h3>
          ) : null}
          {note.html
            ? <div className="github-markdown text-15" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(note.html) }} />
            : <p className="text-sm text-muted-foreground">{tr('Không có ghi chú')}</p>}
        </section>
      ))}
    </div>
  );
});

/** A heading and a few items, as wide as real ones. */
function NotesSkeleton() {
  return (
    <div role="status" aria-label={tr('Đang tải danh sách thay đổi...')} className="animate-pulse space-y-9">
      {[['w-11/12', 'w-4/5', 'w-full', 'w-3/5'], ['w-full', 'w-3/4', 'w-11/12'], ['w-4/5', 'w-full', 'w-2/3']].map((items, group) => (
        <div key={group}>
          <div className="h-6 w-44 rounded bg-muted" />
          <div className="space-y-4 pt-4 pl-7">
            {items.map((width, index) => <div key={index} className={`h-3.5 rounded bg-muted ${width}`} />)}
          </div>
        </div>
      ))}
    </div>
  );
}
