/**
 * "Bài viết áp dụng" of the comment trigger of a Facebook Page: every post, or only the chosen ones. The setting keeps their
 * numbers, separated by commas (empty = every post).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { PostPicture, PostWords } from '@/components/chat/facebookPage/posts/PostSummary';
import { CloseIcon, PlusIcon } from '@/components/common/icons';
import { isFacebookPage } from '@/lib/channels/channelHelper';
import { fbpIpc } from '@/lib/facebookPage/fbpIpc';
import { useAccountStore } from '@/store/accounts/accountStore';
import type { FbpPost } from '../../../../../models/facebookPage/comments';
import { tr } from '../../../../../shared/i18n';
import { PostPickerDialog } from './PostPickerDialog';

const idsOf = (value: unknown): string[] =>
  (Array.isArray(value) ? value : String(value ?? '').split(/[\n,;]/)).map((id) => String(id).trim()).filter(Boolean);

/** What the chosen posts look like. The setting does not tell which Page a post is of: every one of them is asked, here on this computer. */
function useChosenPosts(pageIds: string[], ids: string[]) {
  const [known, setKnown] = useState<Record<string, FbpPost>>({});
  const remember = (posts: FbpPost[]) => setKnown((old) => ({ ...old, ...Object.fromEntries(posts.map((post) => [post.id, post])) }));
  const missing = ids.filter((id) => !known[id]).join(',');
  const pages = pageIds.join(',');
  useEffect(() => {
    if (!missing || !pages) return;
    let left = false;
    for (const accountId of pages.split(',')) {
      fbpIpc.listPosts({ accountId, ids: missing.split(',') }).then((res) => { if (!left && res.success && res.posts.length) remember(res.posts); }, () => {});
    }
    return () => { left = true; };
  }, [missing, pages]);
  return { known, remember };
}

export function PostScopeField({ value, onChange, pageIds, resetKey }: {
  value: unknown;
  onChange: (value: string) => void;
  /** Pages the workflow runs for; none = every Page. */
  pageIds?: string[];
  /** The edited node: what was only looked at in one is forgotten when another opens. */
  resetKey?: string;
}) {
  const accounts = useAccountStore((s) => s.accounts);
  const pages = useMemo(
    () => accounts.filter((account) => isFacebookPage(account.channel) && (!pageIds?.length || pageIds.includes(account.zalo_id))),
    [accounts, pageIds],
  );
  const ids = idsOf(value);
  const { known, remember } = useChosenPosts(pages.map((page) => page.zalo_id), ids);
  // "Chỉ bài đã chọn" before a post is chosen, and the choice that comes back when "Tất cả" was pressed by mistake
  const [some, setSome] = useState(false);
  const last = useRef('');
  const [open, setOpen] = useState(false);
  useEffect(() => { setSome(false); last.current = ''; setOpen(false); }, [resetKey]);

  const chosen = some || ids.length > 0;
  const setMode = (next: boolean) => {
    if (next === chosen) return;
    setSome(next);
    if (!next) last.current = ids.join(',');
    if (!next ? ids.length : last.current) onChange(next ? last.current : '');
  };

  return (
    <div className="space-y-2">
      <div className="wf-seg w-full" role="radiogroup" aria-label={tr('Bài viết áp dụng')}>
        {[{ on: false, label: tr('Tất cả bài viết') }, { on: true, label: tr('Chỉ bài đã chọn') }].map((mode) => (
          <button key={mode.label} type="button" role="radio" aria-checked={mode.on === chosen} data-active={String(mode.on === chosen)}
            onClick={() => setMode(mode.on)} className="wf-seg__btn flex-1 min-w-0 !h-7 !px-1.5">
            <span className="truncate">{mode.label}</span>
          </button>
        ))}
      </div>
      {chosen && ids.map((id) => (
        <div key={id} className="flex items-center gap-2.5 rounded-lg border border-[color:var(--wf-card-border)] p-1.5">
          <PostPicture src={known[id]?.picture ?? ''} className="size-9" />
          {known[id] ? <PostWords post={known[id]} lines={1} className="flex-1" /> : <span className="min-w-0 flex-1 truncate text-13 wf-muted">{tr('Bài viết {{id}}', { id })}</span>}
          <button type="button" className="wf-icon-btn" title={tr('Bỏ bài viết này')} aria-label={tr('Bỏ bài viết này')}
            onClick={() => { setSome(true); onChange(ids.filter((one) => one !== id).join(',')); }}>
            <CloseIcon className="size-3.5" />
          </button>
        </div>
      ))}
      {chosen && pages.length > 0 && (
        <button type="button" className="wf-btn wf-btn--dashed wf-btn--block" onClick={() => setOpen(true)}>
          <PlusIcon className="size-3.5" /> {tr('Chọn bài viết')}
        </button>
      )}
      <p className="wf-help">
        {!chosen ? tr('Bình luận dưới bài nào cũng kích hoạt workflow, kể cả bài đăng sau này.')
          : !pages.length ? tr('Thêm Facebook Page vào Deplao để chọn bài viết.')
            : tr('Chỉ bình luận dưới các bài đã chọn mới kích hoạt workflow. Chưa chọn bài nào = như Tất cả.')}
      </p>
      {open && (
        <PostPickerDialog pages={pages} chosen={ids} onClose={() => setOpen(false)}
          onChoose={(next, posts) => { remember(posts); setSome(true); onChange(next.join(',')); setOpen(false); }} />
      )}
    </div>
  );
}
