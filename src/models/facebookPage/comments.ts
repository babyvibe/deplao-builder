/**
 * Posts and comments of a Facebook Page. Ids are always strings (longer than a JS number holds), times are unix ms.
 */

export interface FbpCommentAuthor {
  /** The same id their Messenger chat with the Page has. */
  id: string;
  name: string;
  picture: string;
}

export interface FbpCommentFile {
  type: 'image' | 'sticker' | 'gif' | 'video' | 'link';
  url: string;
  previewUrl?: string;
  id?: string;
  width?: number;
  height?: number;
  name?: string;
}

/**
 * One comment as Facebook tells it. An answer often holds only a part of it (a live push knows no reaction of the Page):
 * a field that is not there means "not told", and what is stored stays.
 */
export interface FbpComment {
  id: string;
  postId: string;
  /** Facebook's own name for it, when the numbers of post and comment do not make it (a post known by its video or photo). */
  nodeId?: string;
  /** Where its likes and answers go. */
  feedbackId: string;
  /** Where the comments of the post go, when this answer tells it (only with a comment the Page may hide). */
  postPlace?: string;
  /** The comment it answers; '' = written directly under the post. */
  parentId: string;
  /** The comment under the post it belongs to: itself when it is one; '' = not told. */
  rootId: string;
  /** 0 = under the post, 1 = answer, 2 = answer to an answer. */
  depth?: number;
  author: FbpCommentAuthor;
  /** Written by the Page. */
  fromPage: boolean;
  at: number;
  text: string;
  /** People named in the text. */
  mentions: Array<{ id: string; at: number; length: number }>;
  files: FbpCommentFile[];
  link: string;
  /** Hidden by the Page: the author and their friends still see it. */
  hidden?: boolean;
  /** Reaction -> how many people gave it. */
  reactions?: Record<string, number>;
  /** The Page's own reaction; '' = none. */
  own?: string;
  /** Answers under it, of every depth, as Facebook counts them. */
  answers?: number;
  /** Asks for those answers. */
  moreToken?: string;
  /** A private message to the author: once per comment. '' = not possible (a comment of the Page). */
  privateReply?: 'can' | 'done' | '';
}

/** What a comment has beside its text, kept with its message (attachments entry FBP_ENTRY.comment). */
export interface FbpCommentState {
  postId: string;
  parentId: string;
  depth: number;
  link: string;
  hidden?: boolean;
  edited?: boolean;
  privateReply?: 'can' | 'done' | '';
}

/** A comment as Deplao keeps it, for the screens. */
export interface FbpStoredComment extends FbpComment {
  /** The conversation it is shown in; '' = only under the post (a comment of the Page itself). */
  threadId: string;
  /** Its text changed after Deplao first saw it. */
  edited?: boolean;
  deleted?: boolean;
  localPath?: string;
}

export interface FbpPost {
  id: string;
  /** Asks for the post itself. */
  storyId: string;
  /** Where its comments go; '' = not known yet. */
  feedbackId: string;
  text: string;
  picture: string;
  link: string;
  /** FB_PAGE_POST, FB_AD_POST, PHOTOS... as Facebook names it. */
  kind: string;
  at: number;
  comments: number;
  /** Nobody asked Facebook for that number yet: `comments` 0 says nothing then. */
  uncounted?: true;
  reactions: number;
  shares: number;
  /** Last change in its comments, 0 = none known. */
  changedAt: number;
  isRead: boolean;
}

/** Where a customer's messages came from, as far as it could be found: Facebook says it in a line of the chat (shared/facebookPage/messageSource). */
export interface FbpSource {
  kind: 'ad' | 'post' | 'comment';
  /** Opens it on Facebook; '' = Facebook gave no link. */
  link: string;
  post?: FbpPost;
  /** The ad's own words and picture, when its post could not be opened. */
  ad?: { title: string; subtitle: string; picture: string };
  /** The comment the Page answered in private. `threadId`: the conversation it is shown in. */
  comment?: { id: string; text: string; threadId: string };
}

/** What the screens hear about comments: one event for a batch, with every comment as it is now. */
export interface FbpCommentsChanged {
  postId: string;
  comments: FbpStoredComment[];
  /** Too many changed at once to send them along: read the post again. */
  many?: boolean;
  post?: FbpPost;
  /** What the post was called until its number turned up: a list that shows it under that name gives it the new one. */
  was?: string;
}
