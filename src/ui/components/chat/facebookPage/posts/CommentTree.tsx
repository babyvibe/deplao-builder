/**
 * The comments of a post: those directly under it, the newest first, below each of them what answers it (the oldest first, in two steps), and
 * what the Page is writing at the moment. A long row of answers starts folded.
 */
import { useEffect, useRef, useState } from 'react';
import { CommentIcon } from '@/components/common/icons';
import { Spinner } from '@/components/common/PageLoading';
import { Button, EmptyState } from '@/components/ui';
import type { FbpPendingComment } from '@/store/facebookPage/fbpPostStore';
import { counted } from '@/lib/facebookPage/fbpComments';
import { tr } from '../../../../../shared/i18n';
import { CommentRow, LineButton, PendingRow, type CommentActs, type CommentLevel, type Who } from './CommentRow';
import { foldedAnswers, type CommentBranch } from './postTree';
import type { PostInView } from './usePost';

interface Shared {
  accountId: string;
  page: Who;
  /** The comment somebody came for. */
  focusId: string;
  /** The comment being answered. */
  answeringId: string;
  /** The one whose reactions are shown to choose from. */
  pickingId: string;
  act: CommentActs;
}

function Branch({ branch: { root, answers, missing }, pending, ...shared }: Shared & { branch: CommentBranch; pending: FbpPendingComment[] }) {
  const { accountId, page, focusId, answeringId, pickingId, act } = shared;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  /** How many answers were here after all of them were asked for: Facebook may count some that it never gives. */
  const [given, setGiven] = useState(-1);
  const folded = open ? 0 : foldedAnswers(answers, focusId);
  const before = folded + (given === answers.length ? 0 : missing);

  const showAll = async () => {
    setOpen(true);
    if (!missing) return;
    setBusy(true);
    await act.loadAnswers(root.id);
    setBusy(false);
  };
  const asked = useRef(false);
  useEffect(() => {
    if (busy) { asked.current = true; return; }
    if (asked.current) setGiven(answers.length);
    asked.current = false;
  }, [busy]); // eslint-disable-line react-hooks/exhaustive-deps

  const row = (one: CommentBranch['root'], level: CommentLevel) => (
    <CommentRow key={one.id} accountId={accountId} one={one} level={level} page={page} act={act}
      focused={one.id === focusId} answering={one.id === answeringId} picking={one.id === pickingId} />
  );
  return (
    <div>
      {row(root, 0)}
      {before > 0 && (
        <div className="flex items-center gap-2 pl-[3.25rem] pt-1.5 text-13">
          <LineButton disabled={busy} onClick={() => void showAll()}>{tr('Xem {{count}} trả lời trước', counted(before))}</LineButton>
          {busy && <Spinner size={3} />}
        </div>
      )}
      {answers.slice(folded).map(({ one, level }) => row(one, level))}
      {pending.map((one) => <PendingRow key={one.key} one={one} level={1} page={page} act={act} />)}
    </div>
  );
}

const NONE: FbpPendingComment[] = [];

export function CommentTree({ view, pending, ...shared }: Shared & { view: PostInView; pending: FbpPendingComment[] }) {
  const { branches, state, hasOlder } = view;
  // An answer that is on its way stands below what it answers; when that is not shown, on top with the others
  const below = new Map<string, FbpPendingComment[]>();
  const top: FbpPendingComment[] = [];
  for (const one of pending) {
    const root = one.answerTo && view.rootOf(one.answerTo);
    if (root && branches.some((branch) => branch.root.id === root)) below.set(root, [...(below.get(root) ?? []), one]);
    else top.unshift(one);
  }

  return (
    <div>
      {top.map((one) => <PendingRow key={one.key} one={one} level={0} page={shared.page} act={shared.act} />)}
      {branches.map((branch) => <Branch key={branch.root.id} branch={branch} pending={below.get(branch.root.id) ?? NONE} {...shared} />)}
      {state === 'loading' && !branches.length && <div className="flex justify-center py-10 text-muted-foreground" role="status" aria-label={tr('Đang tải bình luận')}><Spinner size={6} /></div>}
      {state === 'ready' && !branches.length && !top.length && !hasOlder && (
        <EmptyState compact icon={<CommentIcon className="size-6" />} title={tr('Chưa có bình luận')} description={tr('Bạn viết bình luận đầu tiên dưới tên Page ở ô bên dưới.')} />
      )}
      {state === 'ready' && hasOlder && (
        <div className="flex justify-center pt-4">
          <Button variant="secondary" size="sm" loading={view.loadingOlder} onClick={() => void view.loadOlder()}>{tr('Xem bình luận cũ hơn')}</Button>
        </div>
      )}
    </div>
  );
}
