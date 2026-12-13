/**
 * Instagram verification window: runs an Instagram login `cookies` step with the shared helper.
 * - kind captcha: loads the page with the step user agent and runs `extract_js` ({captcha_token, captcha_user_agent});
 * - kind web_challenge / web_login: waits until the page URL matches `wait_for_url_pattern`, then returns the
 *   instagram.com session cookies named by the step fields (sessionid, csrftoken, ds_user_id...).
 */
import type { BrowserWindow } from 'electron';
import type { IgLoginStep } from '../../../src/models/instagram';
import { tr } from '../../../src/shared/i18n';
import { runLoginWebStep } from './loginWebStep';

export { LoginWebStepClosedError } from './loginWebStep';

export function runInstagramLoginWebStep(
  step: IgLoginStep,
  opts: { proxyUrl?: string; parent?: BrowserWindow | null },
): Promise<Record<string, string>> {
  return runLoginWebStep(step, {
    proxyUrl: opts.proxyUrl,
    parent: opts.parent,
    title: tr('Xác minh Instagram'),
    partitionPrefix: 'ig-login-web-',
    logTag: '[IGLoginWebStep]',
    collectCookiesWithoutScript: true,
    width: 500,
    height: 760,
  });
}
