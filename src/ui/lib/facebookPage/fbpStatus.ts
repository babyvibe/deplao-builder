/**
 * The state of a Facebook Page's connection in words (pure). A line that broke is opened again by itself, and a Page that was switched
 * off was switched off on purpose: only what needs the person counts as trouble.
 */
import { tr } from '../../../shared/i18n';
import type { FbpSyncProgress } from '../../../models/facebookPage';
import type { FbpStatusEntry } from './fbpIpc';

type Status = Pick<FbpStatusEntry, 'status' | 'reason' | 'message'>;

/** The line is being opened, now or in a moment: nobody has to do anything. */
export const isFbpOpening = (s?: Status | null): boolean =>
  s?.status === 'connecting' || (s?.status === 'disconnected' && (!s.reason || s.reason === 'network'));

/** What is wrong and who has to do something about it; '' when nothing is. */
export const fbpTrouble = (s?: Status | null): string =>
  (s?.status === 'auth_error' || (s?.status === 'disconnected' && !isFbpOpening(s)) ? s.message || '' : '');

/** The loading behind the scenes; '' when there is none. */
export function fbpProgressText(p?: FbpSyncProgress | null): string {
  if (!p || p.finished) return '';
  if (p.phase === 'messages') return tr('Đang tải tin nhắn: {{done}}/{{total}} hội thoại', { done: p.done, total: p.total ?? p.done });
  if (p.phase === 'missed') return tr('Đang tải tin nhắn đến lúc Deplao tắt…');
  return p.done ? tr('Đang tải danh sách hội thoại: {{count}}', { count: p.done }) : tr('Đang tải danh sách hội thoại…');
}
