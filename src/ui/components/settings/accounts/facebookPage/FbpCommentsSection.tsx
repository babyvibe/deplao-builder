/**
 * "Nhận bình luận" (Take comments) of a Facebook Page: comments under its posts come in as conversations beside the messages. On from the
 * start; the switch applies at once. The machine that keeps the Page decides: an employee machine does not show it.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { CommentIcon } from '@/components/common/icons';
import { Button, Switch } from '@/components/ui';
import { fbpIpc, type FbpCommentSettings, type FbpResult } from '@/lib/facebookPage/fbpIpc';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { tr } from '../../../../../shared/i18n';
import { AccountSettingSection } from '../AccountSettingSection';

export default function FbpCommentsSection({ accountId }: { accountId: string }) {
  const isEmployeeMachine = useEmployeeStore((s) => s.mode) === 'employee';
  const [settings, setSettings] = useState<FbpCommentSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // Only the answer to the last question counts
  const asked = useRef(0);

  const take = useCallback(async (question: Promise<FbpResult<FbpCommentSettings>>, failed: (reason: string) => string): Promise<boolean> => {
    const turn = ++asked.current;
    setError('');
    const res = await question.catch((err: any) => ({ success: false as const, error: String(err?.message || err) }));
    if (turn !== asked.current) return true;
    if ('error' in res) { setError(failed(res.error || tr('Lỗi không xác định'))); return false; }
    setSettings({ on: res.on, problem: res.problem });
    return true;
  }, []);

  const load = useCallback(() => {
    if (!isEmployeeMachine) void take(fbpIpc.getCommentSettings({ accountId }), (reason) => tr('Chưa đọc được cài đặt: {{reason}}', { reason }));
  }, [accountId, isEmployeeMachine, take]);
  useEffect(() => {
    load();
    return () => { asked.current++; };
  }, [load]);

  const change = async (on: boolean) => {
    if (!settings || saving) return;
    setSaving(true);
    setSettings({ ...settings, on });
    if (!await take(fbpIpc.setCommentSettings({ accountId, on }), (reason) => tr('Chưa lưu được: {{reason}}', { reason }))) setSettings(settings);
    setSaving(false);
  };

  if (isEmployeeMachine) return null;
  const notice = settings?.on ? settings.problem : '';
  return (
    <AccountSettingSection icon={<CommentIcon className="size-4" />} title={tr('Nhận bình luận')}
      description={settings?.on === false
        ? tr('Đang tắt: bình luận mới không vào Deplao. Bình luận đã có vẫn giữ.')
        : tr('Bình luận dưới bài viết của Page vào danh sách hội thoại, bạn trả lời ngay trong Deplao')}
      action={<Switch checked={settings?.on ?? true} disabled={!settings || saving} onCheckedChange={(on) => void change(on)} aria-label={tr('Nhận bình luận')} />}>
      {error ? (
        <div className="flex flex-wrap items-center gap-2 text-13">
          <span role="alert" className="text-destructive">{error}</span>
          {!settings && <Button variant="ghost" size="sm" onClick={load}>{tr('Thử lại')}</Button>}
        </div>
      ) : notice ? <p className="rounded-lg bg-warning/10 px-3 py-2 text-13 text-foreground">{notice}</p> : undefined}
    </AccountSettingSection>
  );
}
