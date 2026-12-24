/** Release notes for the update window, as the GitHub releases of Deplao show them: in English, whatever the interface language. */
import { GITHUB_RELEASES_API_URL } from './appLinks';
import { markdownToHtml } from './markdownHtml';

/** GitHub slow or out of reach: show what came with the update instead. */
const TIMEOUT_MS = 10_000;

export interface ReleaseNote {
  version: string;
  /** ISO time, null when only the updater's own notes could be had. */
  publishedAt: string | null;
  /** Not sanitized. Empty: this release has no notes. */
  html: string;
}

/**
 * Notes of every version after `current` up to `target`, newest first. `updaterHtml` (GitHub's own HTML of the newest
 * version) stands in when GitHub cannot be asked. Empty: nothing to show.
 */
export async function loadReleaseNotes({ current, target, updaterHtml }: {
  current: string;
  target: string;
  updaterHtml: string;
}): Promise<ReleaseNote[]> {
  const notes = await fetchReleases()
    .then((releases) => releases
      .map(({ tag_name, published_at, body }) => ({ version: tag_name.replace(/^v/, ''), publishedAt: published_at, body }))
      .filter(({ version }) => compareVersions(version, current) > 0 && compareVersions(version, target) <= 0)
      .sort((a, b) => compareVersions(b.version, a.version))
      .map(({ body, ...note }) => ({ ...note, html: markdownToHtml(body || '') })))
    .catch(() => []);
  if (notes.length) return notes;
  return updaterHtml ? [{ version: target, publishedAt: null, html: updaterHtml }] : [];
}

interface GithubRelease {
  tag_name: string;
  published_at: string;
  body: string | null;
}

async function fetchReleases(): Promise<GithubRelease[]> {
  const res = await fetch(`${GITHUB_RELEASES_API_URL}?per_page=30`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  return res.json();
}

/** 1 when a is newer than b, -1 when older, 0 when the same. */
function compareVersions(a: string, b: string): number {
  const [left, right] = [a, b].map((version) => version.split('.').map((part) => parseInt(part, 10) || 0));
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const difference = (left[i] || 0) - (right[i] || 0);
    if (difference) return Math.sign(difference);
  }
  return 0;
}
