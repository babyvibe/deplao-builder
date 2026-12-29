/**
 * What the Page writes in the view of a post (no React). Facebook may take ten seconds for a comment: it stands under the post at once, marked
 * as on its way, and gives its place to the real one. What did not go through stays there with the reason until it is sent again or
 * thrown away; whoever has left the post by then is told.
 */
import { generateTempId } from '@/lib/chat/send/MessageQueue';
import { fbpIpc } from '@/lib/facebookPage/fbpIpc';
import { useAppStore } from '@/store/app/appStore';
import { fbpThreadKey, useFbpPostStore, type FbpPendingComment } from '@/store/facebookPage/fbpPostStore';
import { tr } from '../../../../../shared/i18n';
import type { CommentPicture } from '../comments/fbpComposer';

export interface PostDraft {
  accountId: string;
  postId: string;
  /** The comment it answers; '' = directly under the post. */
  answerTo: string;
  text: string;
  pictures: CommentPicture[];
}

type Place = Pick<PostDraft, 'accountId' | 'postId'>;

function change({ accountId, postId }: Place, update: (list: FbpPendingComment[]) => FbpPendingComment[]): void {
  const key = fbpThreadKey(accountId, postId);
  useFbpPostStore.setState((s) => {
    const { [key]: list = [], ...others } = s.writing;
    const next = update(list);
    return { writing: next.length ? { ...others, [key]: next } : others };
  });
}

const mark = (place: Place, keys: string[], error: string): void =>
  change(place, (list) => list.map((one) => (keys.includes(one.key) ? { ...one, error } : one)));

/** '' = it is on Facebook. */
async function send(place: Place, { answerTo, text, picture }: FbpPendingComment): Promise<string> {
  const what = { accountId: place.accountId, text, ...(picture ? { filePath: picture.path, ...(picture.libraryUuid ? { _libraryUuid: picture.libraryUuid } : {}) } : {}) };
  try {
    const res = await (answerTo ? fbpIpc.answerComment({ ...what, commentId: answerTo }) : fbpIpc.commentOnPost({ ...what, postId: place.postId }));
    return 'error' in res ? res.error || tr('Lỗi không xác định') : '';
  } catch (err: any) {
    return String(err?.message || err);
  }
}

/** One after the other. When one does not go through, those after it wait with it: a picture without its text helps nobody. */
async function sendAll(place: Place, pending: FbpPendingComment[]): Promise<void> {
  for (let i = 0; i < pending.length; i++) {
    const error = await send(place, pending[i]);
    if (!error) {
      change(place, (list) => list.filter((one) => one.key !== pending[i].key));
      continue;
    }
    mark(place, pending.slice(i).map((one) => one.key), error);
    const { view } = useFbpPostStore.getState();
    if (view?.accountId !== place.accountId || view.postId !== place.postId) {
      useAppStore.getState().showNotification(tr('Bình luận dưới bài viết chưa đăng được: {{reason}}', { reason: error }), 'error');
    }
    return;
  }
}

/** A comment holds one picture: the text goes with the first one, the others follow as comments of their own. */
export function writeUnderPost({ accountId, postId, answerTo, text, pictures }: PostDraft): Promise<void> {
  const pending = (pictures.length ? pictures : [undefined]).map((picture, i): FbpPendingComment => ({
    key: generateTempId(), answerTo, text: i ? '' : text, ...(picture ? { picture } : {}), at: Date.now() + i, error: '',
  }));
  change({ accountId, postId }, (list) => [...list, ...pending]);
  return sendAll({ accountId, postId }, pending);
}

export function sendAgain(place: Place, one: FbpPendingComment): Promise<void> {
  mark(place, [one.key], '');
  return sendAll(place, [one]);
}

export const throwAway = (place: Place, key: string): void => change(place, (list) => list.filter((one) => one.key !== key));
