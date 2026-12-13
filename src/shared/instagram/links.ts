/**
 * Instagram link helpers (pure): unwrap Meta redirect links (l.facebook.com, l.instagram.com) and build / parse
 * instagram.com URLs for profiles, posts, reels and stories.
 */

const IG_HOSTS = new Set(['instagram.com', 'www.instagram.com', 'm.instagram.com', 'instagr.am', 'www.instagr.am']);
const REDIRECT_HOSTS = new Set(['l.facebook.com', 'lm.facebook.com', 'l.messenger.com', 'l.instagram.com']);

function parseUrl(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** Real target of a Meta redirect link (`https://l.facebook.com/l.php?u=...`); other links come back unchanged. */
export function unwrapMetaRedirect(url: string): string {
  let current = String(url || '').trim();
  // Redirects may be nested once or twice; never loop forever.
  for (let i = 0; i < 3; i++) {
    const parsed = parseUrl(current);
    if (!parsed || !REDIRECT_HOSTS.has(parsed.hostname.toLowerCase())) return current;
    const target = parsed.searchParams.get('u');
    if (!target) return current;
    const next = parseUrl(target);
    if (!next || !/^https?:$/.test(next.protocol)) return current;
    current = next.toString();
  }
  return current;
}

export function isInstagramUrl(url: string): boolean {
  const parsed = parseUrl(url);
  return !!parsed && /^https?:$/.test(parsed.protocol) && IG_HOSTS.has(parsed.hostname.toLowerCase());
}

const USERNAME_RE = /^[A-Za-z0-9._]{1,30}$/;
const SHORTCODE_RE = /^[A-Za-z0-9_-]{5,64}$/;

export function instagramProfileUrl(username: string): string {
  const name = String(username || '').trim().replace(/^@/, '');
  return USERNAME_RE.test(name) ? `https://www.instagram.com/${name}/` : '';
}

export function instagramPostUrl(shortcode: string): string {
  return SHORTCODE_RE.test(shortcode || '') ? `https://www.instagram.com/p/${shortcode}/` : '';
}

export function instagramReelUrl(shortcode: string): string {
  return SHORTCODE_RE.test(shortcode || '') ? `https://www.instagram.com/reel/${shortcode}/` : '';
}

export function instagramStoryUrl(username: string, storyId?: string): string {
  const profile = instagramProfileUrl(username);
  if (!profile) return '';
  const name = profile.split('/')[3];
  return storyId && /^\d+$/.test(storyId)
    ? `https://www.instagram.com/stories/${name}/${storyId}/`
    : `https://www.instagram.com/stories/${name}/`;
}

/** Direct inbox of a thread (opens the conversation on instagram.com). */
export function instagramThreadUrl(igThreadId: string): string {
  return /^\d+$/.test(igThreadId || '') ? `https://www.instagram.com/direct/t/${igThreadId}/` : '';
}

export type InstagramLink =
  | { type: 'post'; shortcode: string }
  | { type: 'reel'; shortcode: string }
  | { type: 'story'; username: string; storyId?: string }
  | { type: 'profile'; username: string }
  | { type: 'thread'; threadId: string };

const RESERVED_PATHS = new Set([
  'p', 'reel', 'reels', 'tv', 'stories', 'direct', 'explore', 'accounts', 'about', 'legal', 'developer', 'challenge', 'api',
]);

/** What an instagram.com link points to (redirect links are unwrapped first); null for anything else. */
export function parseInstagramUrl(url: string): InstagramLink | null {
  const target = unwrapMetaRedirect(url);
  if (!isInstagramUrl(target)) return null;
  const parts = parseUrl(target)!.pathname.split('/').filter(Boolean);
  if (parts.length === 0) return null;
  const [first, second, third] = parts;
  const head = first.toLowerCase();
  if ((head === 'p' || head === 'tv') && second && SHORTCODE_RE.test(second)) return { type: 'post', shortcode: second };
  if ((head === 'reel' || head === 'reels') && second && SHORTCODE_RE.test(second)) return { type: 'reel', shortcode: second };
  if (head === 'stories' && second && USERNAME_RE.test(second)) {
    return third && /^\d+$/.test(third) ? { type: 'story', username: second, storyId: third } : { type: 'story', username: second };
  }
  if (head === 'direct' && second === 't' && third && /^\d+$/.test(third)) return { type: 'thread', threadId: third };
  // instagram.com/<user>/p/<code> and /<user>/reel/<code> (shared from profiles)
  if (second && (second === 'p' || second === 'reel') && third && SHORTCODE_RE.test(third)) {
    return { type: second === 'p' ? 'post' : 'reel', shortcode: third };
  }
  if (!RESERVED_PATHS.has(head) && USERNAME_RE.test(first) && parts.length === 1) return { type: 'profile', username: first };
  return null;
}
