/**
 * Reads Facebook's answers about posts and comments (pure). Facebook wraps its data in layers that change often, so a value
 * is looked up by the name of its field near the post or comment it belongs to, not by a long path. Whatever an answer
 * does not tell stays undefined.
 */
import type { FbpCustomerCard, FbpCustomerLineKind } from '../../../models/facebookPage';
import type { FbpComment, FbpCommentFile, FbpPost } from '../../../models/facebookPage/comments';
import { facebookAddress, type FbpSourceAd } from '../../../shared/facebookPage/messageSource';
import { fbpReactionEmoji } from '../../../shared/facebookPage/reactions';

/** A Page writes under two ids: its own, and the one of the profile that belongs to it. */
export interface PageIds { pageId: string; profileId: string }

const text = (value: unknown): string => (value == null ? '' : String(value));
const count = (value: unknown): number | undefined => (value == null || !Number.isFinite(Number(value)) ? undefined : Number(value));
const decode = (id: unknown): string => Buffer.from(text(id), 'base64').toString('utf8');

/** The value of the field `key` that lies nearest to the top (and has what `fits` asks for). */
export function dig(value: unknown, key: string, fits: (found: any) => boolean = () => true): any {
  let layer: any[] = [value];
  while (layer.length) {
    const below: any[] = [];
    for (const item of layer) {
      if (!item || typeof item !== 'object') continue;
      if (!Array.isArray(item) && item[key] != null && fits(item[key])) return item[key];
      for (const child of Object.values(item)) if (child && typeof child === 'object') below.push(child);
    }
    layer = below;
  }
  return undefined;
}

const nodesOf = (connection: any): any[] => (Array.isArray(connection?.edges) ? connection.edges.map((e: any) => e?.node).filter(Boolean) : []);
const nextOf = (connection: any): string | null => (connection?.page_info?.has_next_page && connection.page_info.end_cursor ? String(connection.page_info.end_cursor) : null);
/** Addresses of Business Suite open the post for its admins only. */
const publicLink = (url: unknown): string => text(url).replace('//business.facebook.com/', '//www.facebook.com/');

// ─── A comment ──────────────────────────────────────────────────────────────

const size = (image: any): Pick<FbpCommentFile, 'width' | 'height'> =>
  ({ ...(Number(image?.width) ? { width: Number(image.width) } : {}), ...(Number(image?.height) ? { height: Number(image.height) } : {}) });

function readFile(entry: any): FbpCommentFile | null {
  const attachment = entry?.style_type_renderer?.attachment ?? entry;
  const media = attachment?.media;
  const kind = `${text(entry?.style_type_renderer?.__typename)} ${text(media?.__typename)}`;
  const picture = text(media?.image?.uri || media?.photo_image?.uri || media?.preferred_thumbnail?.image?.uri || media?.thumbnailImage?.uri);
  const id = media?.id ? { id: String(media.id) } : {};
  if (/AnimatedImage/.test(kind) && media) {
    return { type: 'gif', url: text(media.animated_image?.uri) || picture, previewUrl: picture, ...id, ...size(media.animated_image) };
  }
  // Its label describes the picture in one long sentence.
  if (/Sticker/.test(kind) && picture) return { type: 'sticker', url: picture, name: text(media.label).slice(0, 120), ...id, ...size(media.image) };
  if (/Video/.test(kind)) {
    const file = ['browser_native_hd_url', 'playable_url_quality_hd', 'browser_native_sd_url', 'playable_url'].map((key) => text(dig(media, key))).find(Boolean) || '';
    return { type: 'video', url: file, previewUrl: picture, ...id, ...size(media?.image) };
  }
  if (/Photo/.test(kind) && picture) return { type: 'image', url: picture, ...id, ...size(media.massive_image ?? media.image) };
  const url = publicLink(attachment?.url);
  return url ? { type: 'link', url, name: text(attachment.title_with_entities?.text ?? attachment.title ?? attachment.source?.text), previewUrl: picture } : null;
}

/** { "👍": 3 } from the list Facebook shows under a comment or a post. */
export function readReactionCounts(feedback: any): Record<string, number> | undefined {
  const edges = feedback?.top_reactions?.edges;
  if (!Array.isArray(edges)) return undefined;
  const counts: Record<string, number> = {};
  for (const edge of edges) {
    const n = Number(edge?.reaction_count) || 0;
    const emoji = fbpReactionEmoji(edge?.node?.id);
    if (n > 0 && emoji) counts[emoji] = (counts[emoji] || 0) + n;
  }
  return counts;
}

const PRIVATE_REPLY: Record<string, 'can' | 'done'> = { REPLYABLE: 'can', ALREADY_REPLIED: 'done' };

export function readComment(node: any, page: PageIds): FbpComment | null {
  const [, postId, id] = /^comment:(\d+)_(\d+)$/.exec(decode(node?.id)) || [];
  const authorId = text(node?.author?.id);
  if (!id || !authorId) return null;
  const link = publicLink(node.feedback?.url);
  const parentId = /_(\d+)$/.exec(decode(node.comment_direct_parent?.id))?.[1] || '';
  // The address names the comment under the post first, then the answer itself. A comment read by its number has none.
  const rootId = /[?&]comment_id=(\d+)/.exec(link)?.[1] || (parentId ? '' : id);
  const body = [node.body, node.preferred_body, node.body_renderer].find((b) => b?.text != null);
  const links: any[] = Array.isArray(node.comment_action_links) ? node.comment_action_links : [];
  const action = (name: string): any => links.find((l) => text(l?.__typename).includes(name))?.comment?.feedback;
  const like = action('ThumbsUpReaction');
  const place = links.map((l) => l?.comment?.parent_feedback?.id).find(Boolean);
  const reply = action('PrivateReply')?.page_private_reply;
  const privately = text(dig(reply, 'status'));
  const reactions = readReactionCounts(like) ?? readReactionCounts(action('ReactionSummary'));
  const pictures = ['profile_picture_depth_0_increased', 'profile_picture_depth_0', 'profile_picture_depth_1'].map((key) => text(node.author[key]?.uri));
  return {
    id, postId, feedbackId: text(node.feedback?.id), parentId, rootId, ...(node.depth == null ? {} : { depth: Number(node.depth) || 0 }),
    author: { id: authorId, name: text(node.author.name), picture: pictures.find(Boolean) || '' },
    fromPage: authorId === page.pageId || authorId === page.profileId,
    at: (Number(node.created_time) || 0) * 1000,
    text: text(body?.text),
    mentions: (Array.isArray(body?.ranges) ? body.ranges : []).filter((r: any) => r?.entity?.id)
      .map((r: any) => ({ id: String(r.entity.id), at: Number(r.offset) || 0, length: Number(r.length) || 0 })),
    files: (Array.isArray(node.attachments) ? node.attachments : []).map(readFile).filter(Boolean) as FbpCommentFile[],
    link, ...(place ? { postPlace: String(place) } : {}),
    ...('spam_display_mode' in node || 'is_hidden_by_viewer' in node
      ? { hidden: node.is_hidden_by_viewer === true || (!!node.spam_display_mode && node.spam_display_mode !== 'none') } : {}),
    ...(reactions ? { reactions } : {}),
    ...(like ? { own: fbpReactionEmoji(like.viewer_feedback_reaction_info?.id) } : {}),
    ...(node.feedback?.replies_fields ? { answers: count(node.feedback.replies_fields.total_count) ?? count(node.feedback.replies_fields.count) ?? 0 } : {}),
    ...(node.feedback?.expansion_info?.expansion_token ? { moreToken: String(node.feedback.expansion_info.expansion_token) } : {}),
    // Facebook offers it for comments of others only: with the other buttons there and this one missing, it is not possible.
    ...(privately || like ? { privateReply: PRIVATE_REPLY[privately] ?? '' } : {}),
  };
}

export interface CommentPage {
  /** Parents before their answers. */
  comments: FbpComment[];
  /** The comments directly in this page, without the answers that came along. */
  own: string[];
  next: string | null;
  /** Every comment of the post, answers included. */
  total?: number;
}

function readConnection(connection: any, page: PageIds): CommentPage {
  const comments: FbpComment[] = [];
  const own: string[] = [];
  const take = (node: any, direct: boolean): void => {
    const comment = readComment(node, page);
    if (!comment) return;
    comments.push(comment);
    if (direct) own.push(comment.id);
    for (const answer of nodesOf(node.feedback?.replies_connection)) take(answer, false);
  };
  for (const node of nodesOf(connection)) take(node, true);
  return { comments, own, next: nextOf(connection), total: count(connection?.total_count) };
}

/** askComments. null: this answer holds no list of comments (the post is gone, or Facebook changed the answer). */
export function readComments(lines: any[], page: PageIds): CommentPage | null {
  const connection = dig(lines[0], 'comment_rendering_instance_for_feed_location')?.comments;
  return Array.isArray(connection?.edges) ? readConnection(connection, page) : null;
}

export function readAnswers(lines: any[], page: PageIds): CommentPage | null {
  const connection = dig(lines[0], 'replies_connection');
  return Array.isArray(connection?.edges) ? readConnection(connection, page) : null;
}

/** askComment. */
export const readOneComment = (lines: any[], page: PageIds): FbpComment | null => readComment(lines[0]?.data?.node, page);
/** askComment: Facebook does not have it any more. An answer that only cannot be read is no such proof. */
export const isGone = (lines: any[]): boolean => lines[0]?.data?.node === null;

/** The comment a writing call answers with. */
export function readWritten(lines: any[], page: PageIds): FbpComment | null {
  const data = lines[0]?.data;
  return readComment(dig(data, 'feedback_comment_edge')?.node ?? dig(data, 'comment'), page);
}

// ─── Posts ──────────────────────────────────────────────────────────────────

export interface ChangedPost {
  itemId: string;
  text: string;
  picture: string;
  kind: string;
  changedAt: number;
  isRead: boolean;
  /** Number of its newest comment. */
  newest: string;
}

export function readChangedPosts(lines: any[]): { posts: ChangedPost[]; next: string | null } | null {
  const connection = dig(lines[0], 'business_comm_items');
  if (!Array.isArray(connection?.edges)) return null;
  return {
    next: nextOf(connection),
    posts: nodesOf(connection).filter((n) => n.id).map((n) => ({
      itemId: String(n.id), text: text(n.comm_title), picture: text(n.thumbnail?.uri), kind: text(n.comm_type), changedAt: (Number(n.last_modified_at) || 0) * 1000,
      isRead: n.is_read !== false, newest: text(n.page_comm_item_parts?.nodes?.[0]?.comm_source_id),
    })),
  };
}

export function readPostOfItem(lines: any[]): { postId: string; storyId: string } | null {
  const item = dig(lines[0], 'commItem');
  const postId = text(item?.comm_source_id);
  return /^\d+$/.test(postId) ? { postId, storyId: text(item.target_id) } : null;
}

/** askPost. `gone`: Facebook has no such post (any more). */
export function readPost(lines: any[]): (Partial<FbpPost> & { id: string; feedbackId: string }) | null {
  const node = lines[0]?.data?.node;
  const place = dig(node, 'feedback_target_with_context', (found) => !!found.comment_list_renderer);
  if (!node?.post_id || !place?.id) return null;
  const story = node.comet_sections?.content?.story ?? {};
  const files = [story.attachments, node.attachments, story.attached_story?.attachments];
  const picture = ['photo_image', 'large_share_image', 'preferred_thumbnail', 'thumbnailImage', 'image'].flatMap((key) => files.map((f) => dig(f, key)))
    .map((p) => text(p?.uri ?? p?.image?.uri)).find(Boolean);
  const summary = place.comet_ufi_summary_and_actions_renderer;
  return {
    id: String(node.post_id), storyId: text(node.id), feedbackId: String(place.id), at: (Number(node.creation_time) || 0) * 1000,
    text: text(story.message?.text) || text(story.attached_story?.message?.text), ...(picture ? { picture } : {}), link: publicLink(node.permalink_url),
    comments: count(dig(place.comment_list_renderer, 'comments')?.total_count) ?? count(dig(summary, 'comment_rendering_instance')?.comments?.total_count) ?? 0,
    reactions: count(dig(summary, 'reaction_count')?.count) ?? 0, shares: count(dig(summary, 'share_count')?.count) ?? 0,
  };
}

/** askAdOfChat. null: the chat did not come from an ad. */
export function readAdOfChat(lines: any[]): FbpSourceAd | null {
  const ad = dig(lines[0], 'ad_context_data');
  const pictures = Array.isArray(ad?.ad_context_media_attachments) ? ad.ad_context_media_attachments : [];
  const told = { title: text(ad?.ad_title), subtitle: text(ad?.ad_subtitle), picture: pictures.map((m: any) => text(m?.media_url)).find(Boolean) || '' };
  return told.title || told.subtitle || told.picture ? told : null;
}

/** askAdOfChat: the number of the ad ("ad group" in Facebook's older words); '' = it names none. */
export const readAdNumberOfChat = (lines: any[]): string => /^\d{5,25}$/.exec(text(dig(lines[0], 'ad_context_data')?.adgroup?.id))?.[0] || '';

/** askAdLinkOfChat. */
export const readAdLink = (lines: any[]): string => text(dig(lines[0], 'ad_url'));

const PROFILE_LINES: Array<[unit: string, kind: FbpCustomerLineKind]> = [
  ['LOCATION', 'lives'], ['HOMETOWN', 'from'], ['EMPLOYMENT', 'work'], ['EDUCATION', 'school'], ['LIKE_SINCE', 'since'],
];

/** askCustomerCard. `now`: Facebook's time, the customer's own clock is told from it. null = Facebook has no card for that person. */
export function readCustomerCard(lines: any[], now: number): Omit<FbpCustomerCard, 'readAt'> | null {
  const card = dig(lines[0], 'retrieve_biz_crm_contact');
  if (!card) return null;
  const about = card.shared_attributes?.profile ?? {};
  const units: any[] = Array.isArray(card.fb_attributes?.profile_units) ? card.fb_attributes.profile_units : [];
  const unit = (type: string): string => text(units.find((u) => u?.unit_type === type)?.text?.text).trim();
  const noted = (...values: unknown[]): string => values.filter((v): v is string => typeof v === 'string' && !!v.trim()).map((v) => v.trim()).join(', ');
  const all: FbpCustomerCard['lines'] = [
    { kind: 'phone', text: noted(about.phone?.phoneNumber ?? about.phone?.national_number) }, { kind: 'email', text: noted(about.email) },
    { kind: 'birthday', text: noted(about.formatted_birthday) }, { kind: 'address', text: noted(about.address, about.city_state) },
    ...PROFILE_LINES.map(([type, kind]) => ({ kind, text: unit(type) })),
  ];
  const links: any[] = Array.isArray(about.profile_uris) ? about.profile_uris : [];
  return { link: links.map((l) => facebookAddress(l?.uri)).find(Boolean) || '', lines: all.filter((line) => line.text), utcOffset: clockIn(unit('LOCAL_TIME'), now) };
}

/** "Giờ địa phương 14:36", "Local time 2:36 PM": how many minutes that clock is ahead of UTC. null = no time in it. */
export function clockIn(words: string, now: number): number | null {
  const [, hours, minutes, half] = /(\d{1,2})[:.](\d{2})\s*([ap]\.?m|sa|ch)?/i.exec(words) ?? [];
  if (!minutes) return null;
  const hour = half ? (Number(hours) % 12) + (/^(p|ch)/i.test(half) ? 12 : 0) : Number(hours);
  const ahead = hour * 60 + Number(minutes) - Math.floor(now / 60_000) % 1440;
  // Time zones are quarters of an hour apart, and the answer was on its way for a moment
  const quarters = ((Math.round(ahead / 15) * 15) % 1440 + 1440) % 1440;
  return quarters > 14 * 60 ? quarters - 1440 : quarters;
}

const STORY = /^S:_I(\d+):(?:VK:)?(\d+)/;

/**
 * The story id of the post a page of facebook.com is about. The page names it itself; one that does not (a photo, a video) may still hold the id of one
 * post of this Page. Several: nobody can tell which, so none.
 */
export function readStoryOfPage(html: string, { pageId, profileId }: PageIds): string {
  const stories = (found: RegExp) => [...html.matchAll(found)].map((m) => decode(m[1])).filter((story) => [pageId, profileId].includes(STORY.exec(story)?.[1] || '-'));
  const named = stories(/"storyID":"(UzpfS[A-Za-z0-9+/]+)/g)[0];
  const others = named ? [] : stories(/\b(UzpfS[A-Za-z0-9+/]{20,})/g);
  const one = named || (new Set(others.map((story) => STORY.exec(story)![2])).size === 1 ? others[0] : '');
  return Buffer.from(one, 'utf8').toString('base64');
}

/** The day Facebook counts a post to: Business Suite lists by Pacific time. */
const facebookDay = (at: number): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(at);

/** askAllPosts. `next`: the day the next page goes up to, '' at the end. A day may be cut in two, so its posts come again. */
export function readAllPosts(lines: any[]): { posts: Array<Partial<FbpPost> & { id: string; at: number }>; next: string } | null {
  const connection = dig(lines[0], 'tofu_unified_table')?.content;
  if (!Array.isArray(connection?.edges)) return null;
  const posts = nodesOf(connection).filter((n) => /^\d+$/.test(text(n.row_id))).map((n) => {
    const info = dig(n, 'entity_info') ?? {};
    return {
      id: String(n.row_id), storyId: text(dig(info, 'story_id')), text: text(info.title), picture: text(info.image_source?.uri), kind: text(info.post_type),
      at: (Number(info.created_at) || 0) * 1000,
    };
  });
  const oldest = Math.min(...posts.map((p) => p.at).filter(Boolean));
  const more = Array.isArray(connection.all_ids) && connection.all_ids.length > connection.edges.length;
  return { posts, next: more && Number.isFinite(oldest) ? facebookDay(oldest) : '' };
}

// ─── Live ───────────────────────────────────────────────────────────────────

export type LiveCommentNews =
  | { kind: 'comment'; comment: FbpComment; total?: number }
  | { kind: 'deleted'; commentId: string }
  | { kind: 'reactions'; feedbackId: string; reactions: Record<string, number> };

/** One push of a stream (commentDocs: follow…). null: nothing Deplao knows. */
export function readLive(data: any, page: PageIds): LiveCommentNews | null {
  const created = dig(data, 'comment_create_subscribe');
  if (created) {
    const comment = readComment(created.feedback_comment_edge?.node, page);
    const total = count(created.feedback?.comment_count?.total_count ?? created.feedback?.comment_count);
    return comment ? { kind: 'comment', comment, ...(total === undefined ? {} : { total }) } : null;
  }
  const deleted = dig(data, 'deleted_comment_id');
  if (deleted) {
    const commentId = /_(\d+)$/.exec(decode(deleted))?.[1] || (/^\d+$/.test(String(deleted)) ? String(deleted) : '');
    return commentId ? { kind: 'deleted', commentId } : null;
  }
  // Likes of a comment and of the post have the same form: the place says which it is.
  const feedback = dig(data, 'feedback');
  const reactions = readReactionCounts(feedback);
  return feedback?.id && reactions ? { kind: 'reactions', feedbackId: String(feedback.id), reactions } : null;
}
