/**
 * XMA share helpers (posts, reels, stories, profiles, links shared in a DM): target link, preview text for the
 * conversation list, and a dedupe key (Instagram may deliver the same share card twice).
 */
import type { IgAttachment, IgShare, IgShareType } from '../../models/instagram';
import { tr } from '../i18n';
import {
  instagramPostUrl, instagramProfileUrl, instagramReelUrl, parseInstagramUrl, unwrapMetaRedirect,
} from './links';

const SHARE_TYPES: readonly IgShareType[] = ['post', 'reel', 'story', 'profile', 'link', 'unknown'];

/** Share type from the bridge, falling back to what the target link points to. */
export function igShareType(share: Partial<IgShare> | null | undefined): IgShareType {
  const declared = share?.type;
  if (declared && declared !== 'unknown' && SHARE_TYPES.includes(declared)) return declared;
  const link = share?.targetUrl ? parseInstagramUrl(share.targetUrl) : null;
  if (link?.type === 'post' || link?.type === 'reel' || link?.type === 'story' || link?.type === 'profile') return link.type;
  if (share?.targetUrl) return 'link';
  return 'unknown';
}

/** Link to open for a share (redirects unwrapped); '' when there is none. */
export function igShareTargetUrl(share: Partial<IgShare> | null | undefined): string {
  const raw = String(share?.targetUrl || '').trim();
  if (raw) {
    const url = unwrapMetaRedirect(raw);
    return /^https?:\/\//i.test(url) ? url : '';
  }
  const type = share?.type;
  const id = String(share?.targetId || '');
  if (type === 'post') return instagramPostUrl(id);
  if (type === 'reel') return instagramReelUrl(id);
  if (type === 'profile') return instagramProfileUrl(id);
  return '';
}

/** Display names of share types (Vietnamese keys, translated where drawn). */
export function igShareTypeLabel(type: IgShareType): string {
  switch (type) {
    case 'post': return tr('Bài viết');
    case 'reel': return tr('Thước phim');
    case 'story': return tr('Tin');
    case 'profile': return tr('Trang cá nhân');
    case 'link': return tr('Liên kết');
    default: return tr('Nội dung chia sẻ');
  }
}

/** One-line preview for the conversation list: "[Thước phim] caption…". */
export function igSharePreviewText(share: Partial<IgShare> | null | undefined, maxLength = 80): string {
  const label = igShareTypeLabel(igShareType(share));
  if (share?.unavailable) return `[${label}] ${tr('Nội dung không còn')}`;
  const body = String(share?.caption || share?.title || share?.headerTitle || share?.subtitle || '').replace(/\s+/g, ' ').trim();
  if (!body) return `[${label}]`;
  const cut = body.length > maxLength ? `${body.slice(0, maxLength - 1)}…` : body;
  return `[${label}] ${cut}`;
}

/** Stable key of the shared object (target id, else target link, else preview media) to drop a repeated card. */
export function igShareDedupeKey(share: Partial<IgShare> | null | undefined): string {
  if (!share) return '';
  const type = igShareType(share);
  if (share.targetId) return `${type}:${share.targetId}`;
  const url = igShareTargetUrl(share);
  if (url) return `${type}:${url}`;
  const media = share.preview?.ref?.mediaId || share.preview?.ref?.shortcode || share.preview?.url;
  return media ? `${type}:${media}` : '';
}

/** Media of a share in display order (preview first when the share has no own media list). */
export function igShareMedia(share: Partial<IgShare> | null | undefined): IgAttachment[] {
  if (!share) return [];
  if (share.media?.length) return share.media;
  return share.preview ? [share.preview] : [];
}
