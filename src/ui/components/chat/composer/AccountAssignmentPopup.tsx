import React, { useEffect, useState } from 'react';
import DataAccessor from '@/lib/data/DataAccessor';
import ipc from '@/lib/ipc';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useAppStore } from '@/store/app/appStore';
import { Spinner } from '@/components/common/PageLoading';
import { ChatIcon, SparklesIcon, UserIcon } from '@/components/common/icons';
import { AI_PLATFORM_META } from '@/components/integration/ai/aiPlatformMeta';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { Select, Button, Dialog, DialogHeader, DialogTitle, DialogDescription, DialogBody, DialogFooter } from '@/components/ui';

interface AIAssistantSummary {
  id: string;
  name: string;
  platform: string;
  model: string;
  enabled: boolean;
  isDefault: boolean;
}

export default function AccountAssignmentPopup({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { accounts } = useAccountStore();
  const [assignments, setAssignments] = useState<Record<string, { suggestion: string | null; panel: string | null }>>({});
  const [assistants, setAssistants] = useState<AIAssistantSummary[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    const promises: Promise<any>[] = [
      DataAccessor.getAssistants(),
      ...accounts.map(acc =>
        DataAccessor.getAccountAssistants(acc.zalo_id).then(res => ({ zaloId: acc.zalo_id, res }))
      ),
    ];
    Promise.all(promises).then(results => {
      const first = results[0];
      if (first?.success) setAssistants(first.assistants || []);

      const assignMap: Record<string, { suggestion: string | null; panel: string | null }> = {};
      for (let i = 1; i < results.length; i++) {
        const r = results[i] as any;
        if (r?.res?.success) {
          assignMap[r.zaloId] = {
            suggestion: r.res.suggestion || null,
            panel: r.res.panel || null,
          };
        }
      }
      setAssignments(assignMap);
    }).catch(() => {}).finally(() => setLoading(false));
  }, [open, accounts]);

  const handleSet = async (zaloId: string, role: 'suggestion' | 'panel', assistantId: string | null) => {
    try {
      const res: any = await ipc.ai?.setAccountAssistant(zaloId, role, assistantId);
      // Employee: saved on Boss, wait for the result. If Boss rejects it (missing ai_assistant permission…), show the error and do not change the choice
      if (res?.success === false) {
        useAppStore.getState().showNotification?.(tr('Không gán được trợ lý: {{v1}}', { v1: (res.error || '') }), 'error');
        return;
      }
      setAssignments(prev => ({
        ...prev,
        [zaloId]: { ...prev[zaloId], [role]: assistantId },
      }));
    } catch {}
  };

  const enabledAssistants = assistants.filter(a => a.enabled);
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }} size="lg">
      <DialogHeader>
        <div>
          <DialogTitle>{trx('<0/> Gán trợ lý theo tài khoản', { 0: <UserIcon className="w-4 h-4 inline" /> })}</DialogTitle>
          <DialogDescription>
            {tr('Mỗi tài khoản Zalo có thể dùng trợ lý riêng cho gợi ý tin nhắn và panel chat AI. Để trống = dùng trợ lý mặc định.')}
          </DialogDescription>
        </div>
      </DialogHeader>

      <DialogBody>
          {loading ? (
            <div className="flex items-center justify-center h-32">
              <Spinner size={5} />
            </div>
          ) : accounts.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-10">{tr('Chưa có tài khoản Zalo nào.')}</p>
          ) : (
            <div className="space-y-3">
              {accounts.map(acc => {
                const assignment = assignments[acc.zalo_id] || { suggestion: null, panel: null };
                return (
                  <div key={acc.zalo_id}
                    className="flex items-center gap-4 bg-card rounded-xl p-4 border border-border/50"
                  >
                    <img src={acc.avatar_url || ''} alt=""
                      className="w-10 h-10 rounded-full bg-muted flex-shrink-0 object-cover"
                    />
                    <div className="flex-shrink-0 min-w-[8.125rem]">
                      <p className="text-sm text-foreground font-medium truncate">{acc.full_name}</p>
                      <p className="text-11 text-muted-foreground">{acc.zalo_id}</p>
                    </div>
                    <div className="flex-1 grid grid-cols-2 gap-3">
                      <div>
                        <label className="text-10 text-muted-foreground block mb-1 font-medium">{trx('<0/> Gợi ý tin nhắn', { 0: <SparklesIcon className="w-3.5 h-3.5 inline" /> })}</label>
                        <Select controlSize="sm"
                          value={assignment.suggestion || ''}
                          onChange={e => handleSet(acc.zalo_id, 'suggestion', e.target.value || null)}
 wrapperClassName="w-full"
                        >
                          <option value="">{tr('Mặc định')}</option>
                          {enabledAssistants.map(a => (
                            <option key={a.id} value={a.id}>{AI_PLATFORM_META[a.platform]?.icon} {a.name}</option>
                          ))}
                        </Select>
                      </div>
                      <div>
                        <label className="text-10 text-muted-foreground block mb-1 font-medium">{trx('<0/> Panel chat AI', { 0: <ChatIcon className="w-4 h-4 inline" /> })}</label>
                        <Select controlSize="sm"
                          value={assignment.panel || ''}
                          onChange={e => handleSet(acc.zalo_id, 'panel', e.target.value || null)}
 wrapperClassName="w-full"
                        >
                          <option value="">{tr('Mặc định')}</option>
                          {enabledAssistants.map(a => (
                            <option key={a.id} value={a.id}>{AI_PLATFORM_META[a.platform]?.icon} {a.name}</option>
                          ))}
                        </Select>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
      </DialogBody>

      <DialogFooter>
        <Button onClick={onClose}>{tr('Đóng')}</Button>
      </DialogFooter>
    </Dialog>
  );
}
