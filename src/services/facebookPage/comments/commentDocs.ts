/**
 * The questions of the Business Suite page about posts and comments, asked as the Page. Read from the page's own code and
 * proved on a real Page on 2026-12-26 (docs/facebook-page/05-binh-luan-giao-thuc.md).
 *
 *  - Facebook knows a question by its number. An old number goes on working for a long time after the page changed; when it
 *    ends the server says so and Deplao needs a new version.
 *  - Every variable a question declares has to be there, the long list of switches (__relay_internal__pv__…) included.
 *  - Pictures come as large as `scale` asks for: 4 gives the original photo.
 */
import type { StreamQuestion } from '../line/liveStreams';

export interface GraphQuestion { name: string; docId: string; variables: Record<string, unknown> }

const SCALE = 4;
/** The place in Business Suite these questions come from. */
const TAB = 'BUSINESS_COMMENT_INBOX_TAB';
const TAB_SOURCE = 107;

const switches = (values: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(values).map(([name, value]) => [`__relay_internal__pv__${name}relayprovider`, value]));

const COMMENT = {
  IsWorkUser: false, CometUFICommentAvatarStickerAnimatedImage: false, CometUFICommentActionLinksRewriteEnabled: true,
  CometUFICommentActionLinkStableIDs: false, ShowWorkplaceAgentAttribution: false,
};
const COMMENTS = { ...COMMENT, CometUFICommentAutoTranslationType: 'ORIGINAL' };

/** What a whole post declares: its reels, stories and group parts too. */
const WHOLE_POST = {
  ...COMMENTS,
  ...Object.fromEntries([
    'CometFeedShareMedia_shouldPrefetchShareImage', 'CometFeedStory_enable_post_permalink_white_space_click', 'CometFeedStory_enable_reactor_facepile',
    'CometImmersivePhotoCanUserDisable3DMotion', 'CometUFIReactionsEnableShortName', 'FBReels_enable_view_dubbed_audio_type_gk', 'GHLShouldChangeAdIdFieldName',
    'GHLShouldChangeSponsoredDataFieldName', 'GeminiUFISaveToKnowledgeHubGK', 'IsMergQAPolls', 'ShouldEnableBakedInTextStories', 'StoriesShouldIncludeFbNotes',
    'TestPilotShouldIncludeDemoAdUseCase', 'WorkCometIsEmployeeGKProvider', 'CometSinglePostDialogContent_isFloatingCTAEnabled', 'ProfileCometSeoIsViewerLoggedOut',
  ].map((name) => [name, false])),
  ...Object.fromEntries([
    'CometUFIShareActionMigration', 'CometUFISingleLineUFI', 'CometUFI_dedicated_comment_routable_dialog_gk', 'FBReelsIFUTileContent_reelsIFUPlayOnHover',
    'FBReelsMediaFooter_comet_enable_reels_ads_gk', 'FBReels_deprecate_short_form_video_context_gk', 'StoriesShouldEnablePhotosensitiveContentWarning',
    'relay_provider_comet_ufi_ssr_seo_defer',
  ].map((name) => [name, true])),
  GroupsCometGYSJFeedItemHeight: 206,
};

const base64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');

export const commentNodeId = (postId: string, commentId: string): string => base64(`comment:${postId}_${commentId}`);
/** `profileId`: the profile that belongs to the Page, not the Page id. */
export const storyIdOf = (profileId: string, postId: string): string => base64(`S:_I${profileId}:${postId}:${postId}`);
/** Where the comments of a post go, from the pfbid part of its address. Facebook makes several of them for one post, and takes any. */
export const feedbackIdOf = (storyFbid: string): string => base64(`feedback:${storyFbid}`);
/** The public address of a post, the other way round; '' when its place is not known. */
export function postLinkOf(profileId: string, feedbackId: string): string {
  const storyFbid = /^feedback:(pfbid\w+)$/.exec(Buffer.from(feedbackId, 'base64').toString('utf8'))?.[1];
  return storyFbid && profileId ? `https://www.facebook.com/permalink.php?story_fbid=${storyFbid}&id=${profileId}` : '';
}
/** The Page's own profile, from a story id. */
export const profileOfStory = (storyId: string): string => /^S:_I(\d+):/.exec(Buffer.from(storyId, 'base64').toString('utf8'))?.[1] || '';

// ─── Reading ────────────────────────────────────────────────────────────────

/** The posts with comments, the one with the newest change first. Light: about 1.8 KB a row. */
export const askChangedPosts = (pageId: string, cursor: string | null = null, count = 20): GraphQuestion => ({
  name: 'BizInboxCommentThreadListContainerQuery', docId: '28655553327402876',
  variables: {
    pageID: pageId, count, cursor, filterType: null, filterIsReadStatus: null, filterOwnerID: null, filterStatus: null, platformFilter: 'FACEBOOK',
    isHighlightedComment: false, isStarsComment: false,
  },
});

/** Which post a row of that list is: 327 bytes. */
export const askPostOfItem = (itemId: string): GraphQuestion =>
  ({ name: 'BizInboxPostDetailViewContainerQuery', docId: '8949772991792747', variables: { commItemID: itemId } });

/**
 * The newest posts of the Page, with or without comments (heavy: only when a person asks). The question knows no cursor:
 * the next page is the posts up to a day (`until`, YYYY-MM-DD in Facebook's own time, the day itself included).
 */
export const askAllPosts = (pageId: string, until = '', count = 12): GraphQuestion => ({
  name: 'useBizWebUnifiedTableInitialLoad_data_refetchable', docId: '29431893843104048',
  variables: {
    callerID: 'BIZWEB_PUBLISHED_POSTS', count, filters: [], ids: [pageId], initialFilters: [], scale: 1, searchString: '', selectionStyle: null,
    // The numbers of all posts in the range come along: that tells whether there are more than this page.
    skipAllIDs: false, sortDirection: 'DESC', sortKey: 'DATE',
    timeRange: until ? { type: 'CUSTOM', start_iso_date: '2004-02-04', end_iso_date: until } : { type: 'LIFETIME' }, visibleColumnKeys: ['TITLE'],
    ...switches({
      shouldFetchAssociatedAdsInfo: false, shouldFetchAMPostPreview: false, shouldFetchEPAPostVariantImage: false, getShouldFetchBizWebBoostWithMuse: false,
    }),
  },
});

/** One post with its text, pictures, counts and the place its comments go. */
export const askPost = (storyId: string): GraphQuestion => ({
  name: 'CometSinglePostDialogContentQuery', docId: '29827380070223548',
  variables: {
    storyID: storyId, feedLocation: 'POST_PERMALINK_DIALOG', feedbackSource: 2, focusCommentID: null, privacySelectorRenderLocation: 'COMET_STREAM',
    renderLocation: 'permalink', scale: SCALE, useDefaultActor: false, ...switches(WHOLE_POST),
  },
});

const NEWEST_FIRST = 'REVERSE_CHRONOLOGICAL_UNFILTERED_INTENT_V1';

/**
 * Ten comments of a post, the newest first; `cursor`: the ones after it. `around` (number of a comment, an answer too): the
 * comment under the post it belongs to with its answers and two neighbours on each side, however far down it is.
 */
export const askComments = (feedbackId: string, cursor: string | null = null, around: string | null = null): GraphQuestion => (cursor
  ? {
    name: 'CommentsListComponentsPaginationQuery', docId: '28308743072135464',
    variables: {
      commentsAfterCount: 10, commentsAfterCursor: cursor, commentsBeforeCount: null, commentsBeforeCursor: null, commentsIntentToken: NEWEST_FIRST, feedLocation: TAB,
      focusCommentID: null, id: feedbackId, scale: SCALE, targetDialect: null, useDefaultActor: false, ...switches(COMMENTS),
    },
  }
  : {
    name: 'CommentListComponentsRootQuery', docId: '40831507786462448',
    variables: {
      commentsIntentToken: NEWEST_FIRST, feedLocation: TAB, feedbackSource: null, focusCommentID: around, scale: SCALE, useDefaultActor: false, id: feedbackId,
      ...switches({ ...COMMENTS, CometUFIShareActionMigration: false }),
    },
  });

/**
 * The answers under a comment (`depth` 0): of every depth in one list, the newest first. Under an answer (1) the list is
 * empty then; it is asked for all the same when answers are missing. `token`: FbpComment.moreToken.
 */
export const askAnswers = (feedbackId: string, token: string, depth = 0, cursor: string | null = null): GraphQuestion => ({
  ...(depth ? { name: 'Depth2CommentsListPaginationQuery', docId: '29521249880842031' } : { name: 'Depth1CommentsListPaginationQuery', docId: '29711252485226229' }),
  variables: {
    clientKey: null, expansionToken: token, feedLocation: TAB, focusCommentID: null, id: feedbackId,
    ...Object.fromEntries(['AfterCount', 'AfterCursor', 'BeforeCount', 'BeforeCursor'].map((end) =>
      [`${depth ? 'subReplies' : 'replies'}${end}`, end === 'AfterCursor' ? cursor : null])),
    scale: SCALE, useDefaultActor: false, ...switches(COMMENTS),
  },
});

/** One comment by its name (commentNodeId). It comes without its depth, its address and its answers. */
export const askComment = (nodeId: string): GraphQuestion => ({
  name: 'CometUFICommentRefetchQuery', docId: '29407755802179021',
  variables: {
    feedLocation: TAB, id: nodeId, scale: SCALE, targetDialect: null, translationType: 'ORIGINAL', useDefaultActor: false,
    commentActionLinksRewriteEnabled: true, ...switches(COMMENT),
  },
});

/**
 * The ad a customer came from, by the number of their chat: its words and pictures, and where it leads. The inbox shows both above the chat; without an
 * ad every field is null. Read from the page's own code on 2026-12-27, seen on chats without an ad only.
 */
export const askAdOfChat = (threadId: string): GraphQuestion =>
  ({ name: 'BusinessCometInboxMessengerDetailViewAdsContextBannerContainerQuery', docId: '27701166999468689', variables: { id: threadId } });
export const askAdLinkOfChat = (threadId: string): GraphQuestion =>
  ({ name: 'BizInboxMessengerAdsContextBannerModalQuery', docId: '9877920738960245', variables: { id: threadId } });

/**
 * The card of a customer beside the chat: the address of their profile, what they show there, contact details the admins noted. Facebook gives the same
 * for a customer who wrote a message and for one who commented (tried on 2026-12-27 on a real Page).
 */
export const askCustomerCard = (pageId: string, personId: string): GraphQuestion => ({
  name: 'BizKitContextCardContainerDetailsQuery', docId: '28636104812712368',
  variables: {
    sellerID: pageId, contactID: null, identity: { contact_id: personId, business_id: pageId, type: 'FB_USER' }, surface: 'INBOX_MESSAGING_FB',
    shouldSkipPageQuery: true, isDependencyOfRemovePageDependencyEnabledTool: false,
  },
});

// ─── Writing ────────────────────────────────────────────────────────────────

export interface CommentText { text: string; mention?: { id: string; length: number } | null }

const message = ({ text, mention }: CommentText) => ({ text, ranges: mention ? [{ entity: { id: mention.id }, length: mention.length, offset: 0 }] : [] });

const photo = (id?: string) => (id ? [{ media: { id } }] : null);

/** Everything written names the Page as its author. */
const as = (pageId: string) => ({ actor_id: pageId, client_mutation_id: '1' });

export interface NewComment extends CommentText {
  /** The post's place for a new comment, the one of the comment under the post for any answer. */
  feedbackId: string;
  /** commentNodeId of the comment that is answered. */
  answerTo?: string;
  photoId?: string;
  /** The same for a second try, so that nothing is posted twice. */
  onceId: string;
  sessionId: string;
}

export const writeComment = (pageId: string, c: NewComment): GraphQuestion => ({
  name: 'useCometUFICreateCommentMutation', docId: '41427720646818810',
  variables: {
    feedLocation: TAB, feedbackSource: TAB_SOURCE, groupID: null, inviteShortLinkKey: null, renderLocation: null, scale: SCALE, useDefaultActor: false,
    focusCommentID: null, translationType: 'ORIGINAL', canUseNicknameOnComet: false,
    input: {
      ...as(pageId), feedback_id: c.feedbackId, ...(c.answerTo ? { reply_comment_parent_fbid: c.answerTo } : {}), message: message(c),
      attachments: photo(c.photoId), feedback_source: TAB, idempotence_token: `client:${c.onceId}`, session_id: c.sessionId,
    },
    ...switches({ ...COMMENTS, groups_comet_use_glv: false }),
  },
});

/** `photoId`: the photo the comment has. An edit that does not name it takes the photo away. */
export const editComment = (pageId: string, nodeId: string, text: CommentText, photoId = ''): GraphQuestion => ({
  name: 'useCometUFIEditCommentMutation', docId: '33838306019137684',
  variables: {
    input: { ...as(pageId), attachments: photo(photoId), comment_id: nodeId, message: message(text) }, feedLocation: TAB, scale: SCALE, useDefaultActor: false,
    translationType: 'ORIGINAL', ...switches(COMMENT),
  },
});

export const deleteComment = (pageId: string, nodeId: string): GraphQuestion => ({
  name: 'useCometUFIDeleteCommentMutation', docId: '30045480291743000',
  variables: {
    groupID: null, input: { ...as(pageId), comment_id: nodeId, remove_location: 'MENU' }, inviteShortLinkKey: null, renderLocation: null, scale: SCALE,
    canUseNicknameOnComet: false, ...switches({ groups_comet_use_glv: false }),
  },
});

export const hideComment = (pageId: string, nodeId: string, hide: boolean): GraphQuestion => ({
  ...(hide ? { name: 'CometUFIHideCommentMutation', docId: '29506856492280014' } : { name: 'CometUFIUnhideCommentMutation', docId: '29048470101520336' }),
  variables: {
    input: { ...as(pageId), comment_id: nodeId, feedback_source: TAB_SOURCE, ...(hide ? { hide_location: 'UFI' } : {}), site: 'comet' }, feedLocation: TAB,
    useDefaultActor: false, scale: SCALE, commentActionLinksRewriteEnabled: true,
    ...switches({ CometUFI_dedicated_comment_routable_dialog_gk: true, CometUFICommentActionLinkStableIDs: false }),
  },
});

/** `reactionId`: of FBP_REACTIONS, '0' takes the Page's reaction back. Works for a comment and for a post. */
export const reactTo = (pageId: string, feedbackId: string, reactionId: string, sessionId: string): GraphQuestion => ({
  name: 'CometUFIFeedbackReactMutation', docId: '29394295053516066',
  variables: {
    input: { ...as(pageId), feedback_id: feedbackId, feedback_reaction_id: reactionId, feedback_source: TAB, session_id: sessionId }, scale: SCALE,
    canUseNicknameOnComet: false, useDefaultActor: false, ...switches({ CometUFIReactionsEnableShortName: false }),
  },
});

/** A message to the author of a comment: Facebook takes one per comment. */
export const writePrivately = (pageId: string, feedbackId: string, text: string, clientId: string): GraphQuestion => ({
  name: 'CometUFICommentPrivateReplyMutation', docId: '28057323083893741',
  variables: { input: { ...as(pageId), feedback_id: feedbackId, feedback_source: TAB, message_body: text, offline_threading_id: clientId } },
});

export const markItemRead = (pageId: string, itemIds: string[]): GraphQuestion =>
  ({ name: 'BizInboxCommItemReadEditMutation', docId: '24153551610913777', variables: { input: { ...as(pageId), ids: itemIds } } });

// ─── Live ───────────────────────────────────────────────────────────────────

export const followNewComments = (postFeedbackId: string): StreamQuestion => ({
  method: 'FBGQLS:COMMENT_CREATE_SUBSCRIBE', docId: '41740732105526158', hint: 'useCometUFICommentCreateSubscription',
  variables: {
    feedbackSource: TAB_SOURCE, feedLocation: TAB, focusCommentID: null, input: { top_level_feedback_id: postFeedbackId }, scale: SCALE,
    translationType: 'ORIGINAL', useDefaultActor: false, ...switches(COMMENTS),
  },
});

export const followDeletedComments = (postFeedbackId: string): StreamQuestion => ({
  method: 'FBGQLS:COMMENT_DELETE_SUBSCRIBE', docId: '9834106456647251', hint: 'CometUFIDeleteCommentSubscription',
  variables: { input: { top_level_feedback_id: postFeedbackId } },
});

export const followCommentReactions = (postFeedbackId: string): StreamQuestion => ({
  method: 'FBGQLS:COMMENT_LIKE_SUBSCRIBE', docId: '40533191692961124', hint: 'CometUFIFeedbackCommentReactSubscription',
  variables: { input: { top_level_feedback_id: postFeedbackId }, isComet: true, scale: 1, useDefaultActor: false },
});

export const followPostReactions = (postFeedbackId: string): StreamQuestion => ({
  method: 'FBGQLS:FEEDBACK_LIKE_SUBSCRIBE', docId: '27230866653191699', hint: 'CometUFIFeedbackReactSubscription',
  variables: { input: { feedback_id: postFeedbackId }, scale: 1, useDefaultActor: false },
});

/** The bell of the Page: only a hint to look at the list of posts now. */
export const followNotifications = (pageId: string): StreamQuestion => ({
  method: 'GRAPHQL:CometNotificationsReceiveLiveQuery', docId: '29612263988410042', actorId: pageId,
  variables: {
    count: 5, environment: 'MAIN_SURFACE', filter_tokens: [], include_filter_config: false, include_side_feed: false, refresh_num: 0, scale: 1, notif_cache_ids: null,
  },
});
