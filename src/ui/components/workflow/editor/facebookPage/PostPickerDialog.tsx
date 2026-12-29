/** Choosing posts of the Pages of a workflow. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PostList } from '@/components/chat/facebookPage/posts/PostList';
import AccountSelect from '@/components/common/accounts/AccountSelect';
import { Button, Dialog, DialogBody, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui';
import { fbpIpc, type FbpEventData } from '@/lib/facebookPage/fbpIpc';
import type { AccountInfo } from '@/store/accounts/accountStore';
import type { FbpPost } from '../../../../../models/facebookPage/comments';
import { tr } from '../../../../../shared/i18n';

/** Facebook's list tells some posts by their row only; a setting needs their number. */
const nameless = (id: string) => id.startsWith('item:');

export function PostPickerDialog({ pages, chosen, onChoose, onClose }: {
  pages: AccountInfo[];
  chosen: string[];
  onChoose: (ids: string[], posts: FbpPost[]) => void;
  onClose: () => void;
}) {
  const [accountId, setAccountId] = useState(pages[0].zalo_id);
  const [ids, setIds] = useState(chosen);
  const picked = useMemo(() => new Set(ids), [ids]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // The posts chosen here, with the Page each one is of
  const met = useRef(new Map<string, { post: FbpPost; accountId: string }>());

  // A post gets its number while the list is open
  useEffect(() => fbpIpc.onEvent(({ type, data }) => {
    const { was, post } = (type === 'comments' ? data : {}) as Partial<FbpEventData['comments']>;
    const known = was && post ? met.current.get(was) : undefined;
    if (!known) return;
    met.current.set(post!.id, { ...known, post: post! });
    setIds((old) => old.map((id) => (id === was ? post!.id : id)));
  }), []);

  const toggle = useCallback((post: FbpPost) => {
    met.current.set(post.id, { post, accountId });
    setIds((old) => (old.includes(post.id) ? old.filter((id) => id !== post.id) : [...old, post.id]));
  }, [accountId]);

  const choose = async () => {
    setSaving(true);
    setError('');
    const numbers: string[] = [];
    for (const id of ids) {
      const known = met.current.get(id);
      if (!nameless(id) || !known) { numbers.push(id); continue; }
      const res = await fbpIpc.listPosts({ accountId: known.accountId, ids: [id] }).catch((err: any) => ({ success: false as const, error: String(err?.message || err) }));
      if ('error' in res || !res.posts[0]) {
        setError(('error' in res && res.error) || tr('Chưa đọc được một bài đã chọn. Bấm chọn lại sau ít giây.'));
        setSaving(false);
        return;
      }
      met.current.set(res.posts[0].id, { ...known, post: res.posts[0] });
      numbers.push(res.posts[0].id);
    }
    onChoose([...new Set(numbers)], [...met.current.values()].map((one) => one.post));
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }} size="md">
      <DialogHeader>
        <div className="min-w-0">
          <DialogTitle>{tr('Chọn bài viết')}</DialogTitle>
          <DialogDescription>{tr('Workflow chỉ chạy với bình luận dưới các bài được chọn.')}</DialogDescription>
        </div>
        <DialogClose />
      </DialogHeader>
      <DialogBody className="space-y-3">
        {pages.length > 1 && <AccountSelect accounts={pages} value={accountId} onChange={(id) => { if (id) setAccountId(id); }} aria-label={tr('Chọn Page')} />}
        <div className="flex h-[min(27rem,52vh)] flex-col overflow-hidden rounded-xl border border-border">
          <PostList key={accountId} accountId={accountId} openId="" onOpen={toggle} picked={picked} />
        </div>
        {error && <p role="alert" className="text-13 text-destructive">{error}</p>}
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>{tr('Huỷ')}</Button>
        <Button loading={saving} onClick={() => void choose()}>{ids.length ? tr('Chọn {{count}} bài', { count: ids.length }) : tr('Xong')}</Button>
      </DialogFooter>
    </Dialog>
  );
}
