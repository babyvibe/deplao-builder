/**
 * The Pages of a Messenger account as a list to tick (one or several). A Page already open with this account is locked; one that
 * another account opens can be ticked to move it here.
 */
import React, { useRef, useState } from 'react';
import { Button, Checkbox } from '@/components/ui';
import { ListEmpty, ListSearchBox } from '@/components/ui/select';
import { AccountAvatar } from '@/components/common/accounts/AccountAvatar';
import { matchAccountSearch } from '@/lib/accounts/accountSearch';
import type { FbpPageChoice } from '@/lib/facebookPage/fbpIpc';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useFbpStatusStore } from '@/store/facebookPage/fbpStatusStore';
import { fbpAccountId } from '../../../../../shared/facebookPage/ids';
import { tr } from '../../../../../shared/i18n';

/** More Pages than this get a search box. */
const SEARCH_MIN = 7;
const ROW = 'w-full items-center gap-3 rounded-lg px-3 py-2 hover:bg-muted';

/** Pages that can be ticked for this Messenger account: all but those it opens already. */
export function useAddablePages(pages: FbpPageChoice[], hostAccountId: string | null): (page: FbpPageChoice) => boolean {
  const status = useFbpStatusStore((s) => s.status);
  return (page) => {
    const known = page.added ? status[fbpAccountId(page.pageId)] : undefined;
    return !page.added || known?.hostAccountId !== hostAccountId || known?.status === 'auth_error';
  };
}

function PageRow({ page, checked, addable, onPick }: { page: FbpPageChoice; checked: boolean; addable: boolean; onPick: (on: boolean) => void }) {
  const accountId = fbpAccountId(page.pageId);
  const hostId = useFbpStatusStore((s) => s.status[accountId]?.hostAccountId);
  const hostName = useAccountStore((s) => s.accounts.find((a) => a.zalo_id === hostId)?.full_name);
  const detail = !page.added ? page.pageId
    : !addable ? tr('Đã thêm')
      : hostName ? tr('Đang mở bằng Messenger {{name}}. Chọn để chuyển sang tài khoản này.', { name: hostName })
        : tr('Đã thêm nhưng chưa mở được. Chọn để mở bằng tài khoản này.');
  return (
    <Checkbox
      checked={checked || !addable}
      disabled={!addable}
      onCheckedChange={onPick}
      className={ROW}
      label={
        <span className="flex min-w-0 items-center gap-3">
          <AccountAvatar account={{ zalo_id: accountId, full_name: page.name, avatar_url: page.avatarUrl, channel: 'facebook_page' }} />
          <span className="min-w-0">
            <span className="block truncate">{page.name}</span>
            <span className="block text-13 font-normal text-muted-foreground">{detail}</span>
          </span>
        </span>
      }
    />
  );
}

export default function PageList({ pages, loading, error, signIn, picked, isAddable, onPick, onReload, onSignIn }: {
  pages: FbpPageChoice[];
  loading: boolean;
  error: string;
  signIn: boolean;
  picked: ReadonlySet<string>;
  isAddable: (page: FbpPageChoice) => boolean;
  onPick: (pageIds: string[], on: boolean) => void;
  onReload: () => void;
  onSignIn: () => void;
}) {
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);

  if (loading) {
    return (
      <div className="rounded-xl border border-border p-1" role="status" aria-label={tr('Đang tải danh sách Page…')}>
        {[0, 1, 2].map((row) => (
          <div key={row} className="flex animate-pulse items-center gap-3 px-3 py-2">
            <span className="size-[1.125rem] rounded bg-muted" />
            <span className="size-8 rounded-full bg-muted" />
            <span className="h-3.5 w-40 rounded bg-muted" />
          </div>
        ))}
      </div>
    );
  }
  if (error && !pages.length) {
    return (
      <div className="flex flex-col items-start gap-3 rounded-xl border border-border px-4 py-4">
        <p role="alert" className="text-sm text-destructive">{error}</p>
        <Button variant="outline" size="sm" onClick={signIn ? onSignIn : onReload}>{signIn ? tr('Đăng nhập lại Messenger') : tr('Thử lại')}</Button>
      </div>
    );
  }
  if (!pages.length) {
    return <p className="rounded-xl border border-border px-4 py-5 text-sm text-muted-foreground">{tr('Tài khoản này chưa quản trị Page nào.')}</p>;
  }

  const shown = pages.filter((p) => matchAccountSearch({ zalo_id: p.pageId, full_name: p.name }, query));
  const addable = shown.filter(isAddable).map((p) => p.pageId);
  const ticked = addable.filter((id) => picked.has(id)).length;
  return (
    <div className="flex max-h-72 flex-col rounded-xl border border-border p-1">
      {pages.length > SEARCH_MIN && (
        <ListSearchBox inputRef={searchRef} value={query} onChange={setQuery} onClear={() => { setQuery(''); searchRef.current?.focus(); }} placeholder={tr('Tìm Page')} />
      )}
      {addable.length > 1 && (
        <Checkbox checked={ticked === addable.length} indeterminate={ticked > 0 && ticked < addable.length} className={`${ROW} shrink-0`}
          onCheckedChange={(on) => onPick(addable, on)} label={tr('Chọn tất cả')} />
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {shown.length === 0
          ? <ListEmpty query={query} onClear={() => setQuery('')} />
          : shown.map((page) => (
            <PageRow key={page.pageId} page={page} checked={picked.has(page.pageId)} addable={isAddable(page)} onPick={(on) => onPick([page.pageId], on)} />
          ))}
      </div>
    </div>
  );
}
