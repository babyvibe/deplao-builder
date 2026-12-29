/**
 * Public Deplao links shown or opened in the app, kept in one place: call sites import from here instead of writing the
 * URL. Only project channels, never a personal profile: help goes to the Telegram community / support account or to
 * GitHub Issues.
 */

/** GitHub repository (owner/name). */
export const GITHUB_REPO = 'babyvibe/deplao-builder';
/** Source code on GitHub (star button, "Hỗ trợ, báo lỗi"). */
export const GITHUB_REPO_URL = `https://github.com/${GITHUB_REPO}`;
/** Bug reports and ideas. */
export const GITHUB_ISSUES_URL = `${GITHUB_REPO_URL}/issues`;
/** Form for a new bug report. */
export const GITHUB_NEW_ISSUE_URL = `${GITHUB_ISSUES_URL}/new`;
/** Every version: installers and notes. */
export const GITHUB_RELEASES_URL = `${GITHUB_REPO_URL}/releases`;
/** Release list of the GitHub API (notes of the versions an update skips). */
export const GITHUB_RELEASES_API_URL = `https://api.github.com/repos/${GITHUB_REPO}/releases`;

/** Deplao support account on Telegram. */
export const SUPPORT_TELEGRAM_URL = 'https://t.me/babyvibe9';
/** Deplao user community on Telegram (questions, help when something goes wrong). */
export const COMMUNITY_TELEGRAM_URL = 'https://t.me/DeplaoCommunity';

/** User guide on the Deplao website ("Hướng dẫn sử dụng" in the Tools menu and in the top bar ⋯ menu). */
export const USER_GUIDE_URL = 'https://deplaoapp.com/docs';
/** Terms of use and privacy policy: the full, dated text. Settings → Giới thiệu only carries a summary. */
export const TERMS_URL = 'https://deplaoapp.com/terms';

/** One GitHub issue (a known problem a guide points to). */
export function githubIssueUrl(issue: number): string {
  return `${GITHUB_ISSUES_URL}/${issue}`;
}

/** Release page of one version ("26.12.2" → …/releases/tag/v26.12.2). */
export function githubReleaseTagUrl(version: string): string {
  return `${GITHUB_RELEASES_URL}/tag/v${version}`;
}

/** Direct download of one file of the latest release (macOS installers). */
export function githubLatestDownloadUrl(fileName: string): string {
  return `${GITHUB_RELEASES_URL}/latest/download/${fileName}`;
}

/** A link as written for people: no https:// or www., no trailing slash ("t.me/DeplaoCommunity"). */
export function linkLabel(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, '');
}
