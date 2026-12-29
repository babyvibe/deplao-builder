/**
 * Asks Facebook the questions of commentDocs for one Page and turns a refusal into an error with a text for the screen.
 * When Facebook asks for a pause, nothing is written under this Page for half an hour; reading goes on, more slowly
 * (commentSync). What is written leaves in turn with the messages of the Page (send/fbpPacing).
 */
import { tr } from '../../../shared/i18n';
import { BridgeError } from '../../bridges/BridgeError';
import { fbpDeps, fbpWarn } from '../fbpDeps';
import { sessionText } from '../FacebookPageService';
import { paced } from '../send/fbpPacing';
import type { GraphRefusal } from '../session/suiteGraph';
import type { GraphQuestion } from './commentDocs';

const PAUSE_MS = 30 * 60_000;
const pausedUntil = new Map<string, number>();

export const isPaused = (accountId: string): boolean => (pausedUntil.get(accountId) ?? 0) > fbpDeps().now();

const pausedError = (): BridgeError =>
  new BridgeError('TEMP_BANNED', tr('Facebook đang tạm hạn chế Page này. Deplao dừng viết bình luận 30 phút để bảo vệ Page, bạn thử lại sau nhé.'));

export const outdatedError = (): BridgeError =>
  new BridgeError('UNKNOWN_METHOD', tr('Facebook vừa đổi phần bình luận. Hãy cập nhật Deplao bản mới nhất, tin nhắn của Page vẫn dùng bình thường.'));

function refused(accountId: string, what: string, { problem, code, message }: GraphRefusal): BridgeError {
  fbpWarn(`${what}: ${problem} ${code || ''} ${message}`);
  switch (problem) {
    case 'sign_in': return new BridgeError('AUTH_EXPIRED', sessionText('signed_out'));
    case 'blocked': pausedUntil.set(accountId, fbpDeps().now() + PAUSE_MS); return pausedError();
    case 'outdated': return outdatedError();
    case 'too_long': return new BridgeError('BAD_REQUEST', tr('Bình luận dài quá, Facebook không nhận'));
    case 'network': return new BridgeError('NETWORK', tr('Không kết nối được Facebook, bạn thử lại nhé'));
    case 'timeout': return new BridgeError('TIMEOUT', tr('Facebook chưa trả lời, bạn thử lại nhé'));
    default: return new BridgeError('BAD_REQUEST', tr('Facebook không nhận: {{reason}}', { reason: message }));
  }
}

/** The lines of the answer. */
export async function readFacebook(accountId: string, question: GraphQuestion): Promise<any[]> {
  const answer = await fbpDeps().graph(accountId, question);
  if ('lines' in answer) return answer.lines;
  throw refused(accountId, question.name, answer);
}

/** After a TIMEOUT Facebook may have done it all the same: the caller looks before anybody writes again. */
export function writeFacebook(accountId: string, question: GraphQuestion): Promise<any[]> {
  return paced(accountId, () => {
    if (isPaused(accountId)) throw pausedError();
    return readFacebook(accountId, question);
  });
}

/** Sends a photo up and returns its number. */
export async function sendPhotoUp(accountId: string, profileId: string, placeId: string, file: string): Promise<string> {
  if (isPaused(accountId)) throw pausedError();
  const answer = await fbpDeps().uploadPhoto(accountId, profileId, placeId, file);
  if ('id' in answer) return answer.id;
  throw refused(accountId, 'photo of a comment', answer);
}

export function resetCommentGateForTests(): void {
  pausedUntil.clear();
}
