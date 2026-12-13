import React from 'react';
import { useAppStore } from '@/store/app/appStore';
import ipc, { buildZaloAuth } from '@/lib/ipc';
import * as channelIpc from '../../../lib/channels/channelIpc';
import { CHANNEL } from '@/lib/channels/channelHelper';
import { tr } from '../../../../shared/i18n';
import { Input, Textarea, Button, Switch, DateInput, Dialog, DialogHeader, DialogTitle, DialogBody, DialogFooter } from '@/components/ui';

const QUESTION_MAX = 200;

/** CreatePollDialog - create a new poll in the group */
export function CreatePollDialog({ groupId, activeAccountId, channel, onClose }: {
  groupId: string; activeAccountId: string; channel?: string; onClose: () => void;
}) {
  const [question, setQuestion] = React.useState('');
  const [options, setOptions] = React.useState(['', '']);
  const [expiredTime, setExpiredTime] = React.useState('');
  const [allowMulti, setAllowMulti] = React.useState(true);
  const [allowAdd, setAllowAdd] = React.useState(true);
  const [hidePreview, setHidePreview] = React.useState(false);
  const [isAnon, setIsAnon] = React.useState(false);
  const [creating, setCreating] = React.useState(false);
  const showNotification = useAppStore(s => s.showNotification);

  const setOption = (i: number, val: string) => setOptions(prev => prev.map((o, idx) => idx === i ? val : o));
  const addOption = () => { if (options.length < 20) setOptions(prev => [...prev, '']); };
  const removeOption = (i: number) => { if (options.length > 2) setOptions(prev => prev.filter((_, idx) => idx !== i)); };

  const handleCreate = async () => {
    const q = question.trim();
    const opts = options.map(o => o.trim()).filter(Boolean);
    if (!q) { showNotification(tr('Vui lòng nhập câu hỏi bình chọn'), 'error'); return; }
    if (q.length > QUESTION_MAX) { showNotification(tr('Chủ đề bình chọn tối đa {{v1}} ký tự', { v1: QUESTION_MAX }), 'error'); return; }
    if (opts.length < 2) { showNotification(tr('Cần ít nhất 2 lựa chọn'), 'error'); return; }
    setCreating(true);
    try {
      let res;
      if (channel !== CHANNEL.ZALO) {
        res = await channelIpc.createPoll(channel as any, {
          accountId: activeAccountId,
          threadId: groupId,
          question: q,
          options: opts,
        });
      } else {
        const accRes = await ipc.login?.getAccounts();
        const acc = accRes?.accounts?.find((a: any) => a.zalo_id === activeAccountId) || accRes?.accounts?.[0];
        if (!acc) throw new Error('No account');
        const expMs = expiredTime ? new Date(expiredTime).getTime() : 0;
        res = await ipc.zalo?.createPoll({
          auth: buildZaloAuth(acc, activeAccountId),
          options: {
            question: q,
            options: opts,
            expiredTime: expMs,
            allowMultiChoices: allowMulti,
            allowAddNewOption: allowAdd,
            hideVotePreview: hidePreview,
            isAnonymous: isAnon,
          },
          groupId,
        });
      }
      if (res?.success) {
        showNotification(tr('Đã tạo bình chọn'), 'success');
        onClose();
      } else {
        showNotification(tr('Tạo bình chọn thất bại: {{v1}}', { v1: (res?.error || tr('Lỗi không xác định')) }), 'error');
      }
    } catch (e: any) {
      showNotification(tr('Lỗi: {{message}}', { message: e.message }), 'error');
    } finally { setCreating(false); }
  };

  const hasInput = question.trim() !== '' || options.some(o => o.trim() !== '');

  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose(); }} size="lg" dirty={hasInput} onClick={e => e.stopPropagation()}>
      <DialogHeader>
        <DialogTitle>{tr('Tạo bình chọn')}</DialogTitle>
      </DialogHeader>

      <DialogBody>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Left: question + options */}
          <div className="space-y-4">
            <div>
              <label className="text-sm text-foreground/80 font-medium mb-1.5 block">{tr('Chủ đề bình chọn')}</label>
              <Textarea
                value={question}
                onChange={e => setQuestion(e.target.value)}
                limit={QUESTION_MAX}
                placeholder={tr('Đặt câu hỏi bình chọn')}
                rows={3}
                className="w-full resize-none"
              />
            </div>

            <div>
              <label className="text-sm text-foreground/80 font-medium mb-1.5 block">{tr('Các lựa chọn')}</label>
              <div className="space-y-2">
                {options.map((opt, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <Input
                      value={opt}
                      onChange={e => setOption(i, e.target.value)}
                      placeholder={tr('Lựa chọn {{v1}}', { v1: i + 1 })}
                      className="flex-1"
                    />
                    {options.length > 2 && (
                      <button onClick={() => removeOption(i)}
                        className="w-7 h-7 flex items-center justify-center text-muted-foreground hover:text-red-400 transition-colors">
                        <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                          <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                        </svg>
                      </button>
                    )}
                  </div>
                ))}
              </div>
              {options.length < 20 && (
                <button onClick={addOption}
                  className="mt-2 flex items-center gap-1.5 text-blue-400 hover:text-blue-300 text-sm font-medium transition-colors">
                  <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                    <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
                  </svg>
                  {tr('Thêm lựa chọn')}
                </button>
              )}
            </div>
          </div>

          {/* Right: settings */}
          <div className="space-y-4">
            <div>
              <label className="text-sm text-foreground/80 font-medium mb-1.5 block">{tr('Thời hạn bình chọn')}</label>
              <div className="flex items-center gap-2">
                <DateInput
                  className="min-w-0 flex-1"
                  type="datetime-local"
                  value={expiredTime}
                  onChange={e => setExpiredTime(e.target.value)}
                  min={new Date().toISOString().slice(0, 16)}
                  placeholder={tr('Không thời hạn')}
                />
                {expiredTime && (
                  <Button variant="ghost" size="icon-sm" aria-label={tr('Bỏ thời hạn')} onClick={() => setExpiredTime('')}>
                    <svg width="0.8125rem" height="0.8125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                      <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                    </svg>
                  </Button>
                )}
              </div>
              {!expiredTime && <p className="text-xs text-muted-foreground mt-1">{tr('Không giới hạn thời gian')}</p>}
            </div>

            <div>
              <p className="text-sm text-foreground/80 font-medium mb-2">{tr('Thiết lập nâng cao')}</p>
              <div className="space-y-2.5">
                <Switch label={tr('Chọn nhiều phương án')} checked={allowMulti} onCheckedChange={setAllowMulti} />
                <Switch label={tr('Có thể thêm phương án')} checked={allowAdd} onCheckedChange={setAllowAdd} />
              </div>
            </div>

            <div>
              <p className="text-sm text-foreground/80 font-medium mb-2">{tr('Bình chọn ẩn danh')}</p>
              <div className="space-y-2.5">
                <Switch label={tr('Ẩn kết quả khi chưa bình chọn')} checked={hidePreview} onCheckedChange={setHidePreview} />
                <Switch label={tr('Ẩn người bình chọn')} checked={isAnon} onCheckedChange={setIsAnon} />
              </div>
            </div>
          </div>
        </div>
      </DialogBody>

      <DialogFooter>
        <Button variant="secondary" onClick={onClose}>{tr('Huỷ')}</Button>
        <Button onClick={handleCreate} loading={creating} disabled={!question.trim() || options.filter(o => o.trim()).length < 2}>
          {tr('Tạo bình chọn')}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
