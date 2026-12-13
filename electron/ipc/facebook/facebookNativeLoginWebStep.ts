/**
 * facebookNativeLoginWebStep.ts
 * Runs a Messenger Lite login `cookies` step (Google reCAPTCHA) in a throwaway
 * browser window: load the step URL, run its `extract_js` and return the
 * values it resolves to, which are then submitted to fbchat-login-bridge.
 *
 * The window itself is the shared helper electron/app/login/loginWebStep.ts
 * (also used by Instagram): no Node access, an in-memory session of its own
 * (cleared afterwards) and the login proxy, so Facebook sees the same network
 * as the rest of the login.
 */

import type { BrowserWindow } from 'electron';
import type { NativeLoginStep } from '../../../src/services/facebook/e2ee/FacebookE2EEBridge';
import { tr } from '../../../src/shared/i18n';
import { LoginWebStepClosedError, runLoginWebStep } from '../../app/login/loginWebStep';

export { LoginWebStepClosedError as NativeLoginWebStepClosedError };

export async function runNativeLoginWebStep(
  step: NativeLoginStep,
  opts: { proxyUrl?: string; parent?: BrowserWindow | null },
): Promise<Record<string, string>> {
  return runLoginWebStep(step, {
    proxyUrl: opts.proxyUrl,
    parent: opts.parent,
    title: tr('Xác minh Facebook'),
    partitionPrefix: 'fb-login-web-',
    logTag: '[FBLoginWebStep]',
  });
}
