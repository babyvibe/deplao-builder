/**
 * Posts of Facebook Pages on the screen: which one is open as a whole (components/chat/facebookPage/posts), what is known of the posts that
 * conversations are about or came from, and which comment conversations write to the customer in private at the moment.
 */
import { create } from 'zustand';
import { fbpIpc } from '@/lib/facebookPage/fbpIpc';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useChatStore } from '@/store/chat/chatStore';
import type { FbpPost, FbpSource } from '../../../models/facebookPage/comments';
import { FBP_CHANNEL, fbpCommentThread } from '../../../shared/facebookPage/ids';
import { tr } from '../../../shared/i18n';

export interface FbpPostsView {
  accountId: string;
  /** '' = the list of posts. */
  postId: string;
  /** The comment to show first. */
  commentId?: string;
  /** What is known of the post already: shown until it is loaded. */
  post?: FbpPost;
  /** The conversation it was opened over (postsPlace): it closes when another one is opened. */
  over: string;
  /** Another one each time something is opened, also the same post again. */
  visit: number;
}

export const postsPlace = (accountId: string | null, threadId: string | null): string => `${accountId || ''}|${threadId || ''}`;

/** A comment of the Page on its way to Facebook, shown under the post meanwhile. */
export interface FbpPendingComment {
  key: string;
  /** The comment it answers; '' = directly under the post. */
  answerTo: string;
  text: string;
  /** `preview`: what is shown of it. */
  picture?: { path: string; libraryUuid?: string; preview?: string };
  at: number;
  /** Why it did not go through; '' = it is still on its way. */
  error: string;
}

export interface FbpThreadPost {
  post: FbpPost;
  /** The customer has a Messenger chat with the Page too. */
  hasChat: boolean;
}

/** What a line of Facebook about an ad, a post or a comment is about (chat/facebookPage/FbpSourceCard). */
export interface FbpLineSource {
  /** null = nothing: it was not found yet, or the line is about no post. */
  source: FbpSource | null;
  state: 'loading' | 'ready' | 'failed';
  error: string;
}

interface FbpPostState {
  view: FbpPostsView | null;
  openPosts: (accountId: string, postId?: string, more?: Pick<FbpPostsView, 'commentId' | 'post'>) => void;
  closePosts: () => void;
  /** The number of a post turned up: it was known by its row in Facebook's list only. */
  postNamed: (accountId: string, was: string, postId: string) => void;

  /** By `<account>_<thread>`. */
  threads: Record<string, FbpThreadPost>;
  /** By `<account>_<post>`: what the Page writes under a post in its view (posts/postWriting). */
  writing: Record<string, FbpPendingComment[]>;

  /** Asks for the post of a conversation; what is here stays shown meanwhile. */
  loadThread: (accountId: string, threadId: string) => Promise<void>;
  /** Where Messenger chats came from, by `<account>_<thread>`; read for the AI (prepareForAi). */
  chatSources: Record<string, FbpSource | null>;
  loadChatSource: (accountId: string, threadId: string) => Promise<void>;
  /** By `<account>_<message>`. */
  sources: Record<string, FbpLineSource>;
  /** Asks once what a line is about; `again`: Facebook once more, also if it did not show the post a moment ago. */
  loadSource: (accountId: string, line: { threadId: string; msgId: string }, again?: boolean) => Promise<void>;
  /** Commenters whose Messenger chat is further down the list than what is loaded of it, by `<account>_<customer>`. */
  chats: Record<string, true>;
  /** Looks whether a commenter has one. */
  findChat: (accountId: string, customerId: string) => Promise<void>;
  /** Facebook, or this app, changed something about a post. */
  takePost: (accountId: string, post: FbpPost) => void;
  /** Asks Facebook for the post itself: the large picture, new links, all of its text. What is here stays shown meanwhile, and when it fails. */
  renewPost: (accountId: string, postId: string) => Promise<void>;

  /** Conversations whose composer writes in private; the value is the comment the message answers. */
  privateTo: Record<string, string>;
  setPrivate: (accountId: string, threadId: string, commentId: string | null) => void;
  /** Those whose private message is on its way: Facebook may take some seconds. */
  privateSending: Record<string, boolean>;
}

export const fbpThreadKey = (accountId: string, threadId: string): string => `${accountId}_${threadId}`;

let visits = 0;
const lookingFor = new Set<string>();

/** Changes those of an account that `shows` picks; the same object when there is none. */
function changed<T>(all: Record<string, T>, accountId: string, shows: (one: T) => boolean, change: (one: T) => T): Record<string, T> {
  const keys = Object.keys(all).filter((key) => key.startsWith(`${accountId}_`) && shows(all[key]));
  return keys.length ? { ...all, ...Object.fromEntries(keys.map((key) => [key, change(all[key])])) } : all;
}

export const useFbpPostStore = create<FbpPostState>((set, get) => ({
  view: null,
  openPosts: (accountId, postId = '', more = {}) => set({
    view: {
      accountId, postId, ...more, visit: ++visits,
      over: postsPlace(useAccountStore.getState().activeAccountId, useChatStore.getState().activeThreadId),
    },
  }),
  closePosts: () => set((s) => (s.view ? { view: null } : s)),
  postNamed: (accountId, was, postId) => set((s) => (s.view?.accountId === accountId && s.view.postId === was ? { view: { ...s.view, postId } } : s)),

  writing: {},
  threads: {},
  loadThread: async (accountId, threadId) => {
    const res = await fbpIpc.threadPost({ accountId, threadId }).catch(() => null);
    if (!res?.success) return;
    const known = get().threads[fbpThreadKey(accountId, threadId)];
    if (known && known.hasChat === res.hasChat && JSON.stringify(known.post) === JSON.stringify(res.post)) return;
    set((s) => ({ threads: { ...s.threads, [fbpThreadKey(accountId, threadId)]: { post: res.post, hasChat: res.hasChat } } }));
  },
  chatSources: {},
  loadChatSource: async (accountId, threadId) => {
    const res = await fbpIpc.chatSource({ accountId, threadId });
    if (!res?.success) return; // what is known stays
    set((s) => ({ chatSources: { ...s.chatSources, [fbpThreadKey(accountId, threadId)]: res.source } }));
  },
  sources: {},
  loadSource: async (accountId, { threadId, msgId }, again = false) => {
    const key = fbpThreadKey(accountId, msgId);
    const known = get().sources[key];
    if (known?.state === 'loading' || (known?.state === 'ready' && !again)) return;
    const put = (next: Partial<FbpLineSource>) => set((s) => ({ sources: { ...s.sources, [key]: { source: known?.source ?? null, state: 'ready', error: '', ...next } } }));
    put({ state: 'loading' });
    const res = await fbpIpc.messageSource({ accountId, threadId, msgId, again }).catch((err: any) => ({ success: false as const, error: String(err?.message || err) }));
    put('error' in res ? { state: 'failed', error: res.error || tr('Lỗi không xác định') } : { source: res.source });
  },
  chats: {},
  findChat: async (accountId, customerId) => {
    const key = fbpThreadKey(accountId, customerId);
    if (!customerId || get().chats[key] || lookingFor.has(key) || useChatStore.getState().contacts[accountId]?.some((c) => c.contact_id === customerId)) return;
    lookingFor.add(key);
    const res = await fbpIpc.customerThreads({ accountId, customerId }).catch(() => null);
    lookingFor.delete(key);
    if (res?.success && res.hasChat) set((s) => ({ chats: { ...s.chats, [key]: true } }));
  },
  takePost: (accountId, post) => set((s) => {
    const threads = changed(s.threads, accountId, (one) => one.post.id === post.id, (one) => ({ ...one, post }));
    const sources = changed(s.sources, accountId, (one) => one.source?.post?.id === post.id, (one) => ({ ...one, source: { ...one.source!, post } }));
    return threads === s.threads && sources === s.sources ? s : { threads, sources };
  }),

  renewPost: async (accountId, postId) => {
    const res = await fbpIpc.postDetails({ accountId, postId }).catch(() => null);
    if (res?.success) get().takePost(accountId, res.post);
  },

  privateSending: {},
  privateTo: {},
  setPrivate: (accountId, threadId, commentId) => set((s) => {
    const { [fbpThreadKey(accountId, threadId)]: _old, ...others } = s.privateTo;
    return { privateTo: commentId ? { ...others, [fbpThreadKey(accountId, threadId)]: commentId } : others };
  }),
}));

/** Loads what postForAi says about a Messenger chat of a Page. Other chats have nothing to load. */
export async function prepareForAi(accountId: string, threadId: string): Promise<void> {
  if (fbpCommentThread(threadId)) return;
  if (useAccountStore.getState().accounts.find((a) => a.zalo_id === accountId)?.channel !== FBP_CHANNEL) return;
  await useFbpPostStore.getState().loadChatSource(accountId, threadId);
}

/** The ad or post a Messenger chat came from, as one sentence for the prompt; '' when nothing is known. */
function sourceForAi(source: FbpSource | null | undefined): string {
  if (!source) return '';
  const from = source.kind === 'ad' ? 'Khách nhắn từ một quảng cáo của Page'
    : source.kind === 'post' ? 'Khách nhắn từ một bài viết của Page'
      : 'Khách từng bình luận dưới một bài viết của Page và được Page nhắn riêng';
  // Their own comment comes first: a long post must not cut it off
  const details = ([['Bình luận của khách', source.comment?.text], ['Tiêu đề quảng cáo', source.ad?.title], ['Mô tả quảng cáo', source.ad?.subtitle], ['Nội dung bài viết', source.post?.text]] as const)
    .flatMap(([name, text]) => (text?.trim() ? [`${name}: "${text.trim()}"`] : []))
    .join('. ').slice(0, 1500);
  return `[${from}${details ? `. ${details}` : ''}]`;
}

/**
 * What an AI has to know before it reads the comments of a conversation: the post they stand under, as far as it was loaded, and that
 * everybody can read the answer. For a Messenger chat of a Page: the ad or post it came from (loaded by prepareForAi). '' for any other
 * conversation. Text for the prompt, never shown: not translated.
 */
export function postForAi(accountId: string, threadId: string): string {
  if (!fbpCommentThread(threadId)) return sourceForAi(useFbpPostStore.getState().chatSources[fbpThreadKey(accountId, threadId)]);
  const text = useFbpPostStore.getState().threads[fbpThreadKey(accountId, threadId)]?.post.text.trim().slice(0, 1500);
  return `[Khách bình luận công khai dưới một bài viết của Page${text ? `: "${text}"` : ''}. Ai cũng đọc được câu trả lời: không nhắc lại số điện thoại, địa chỉ hay đơn hàng của khách.]`;
}
