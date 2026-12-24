import React, { useCallback, useEffect, useState } from 'react';
import PageLoading from '@/components/common/PageLoading';
import DataAccessor from '@/lib/data/DataAccessor';
import { useWorkspaceStore } from '@/store/app/workspaceStore';
import AIAssistantDetailPage from './AIAssistantDetailPage';
import AccountAssignmentPopup from '@/components/chat/composer/AccountAssignmentPopup';
import { BotIcon, UserIcon } from '@/components/common/icons';
import { AIPlatformLogo, aiAssistantSubtitle } from './aiPlatformMeta';
import { usePluginAiProviderLabels } from '@/hooks/plugins/usePluginAiProviders';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import StoreInstallHost from '@/components/plugins/store/StoreInstallHost';
import LocalAiSuggestion, { localAiActionLabel, useLocalAiApp } from './LocalAiSuggestion';
import { Button } from '@/components/ui';

interface AIAssistantSummary {
  id: string;
  name: string;
  platform: string;
  model: string;
  /** Provider reference of an assistant served by an app (plugin://<pluginId>/<providerId>); a custom endpoint for the others. */
  baseUrl?: string | null;
  enabled: boolean;
  isDefault: boolean;
  updatedAt: number;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

export default function AIAssistantPage() {
  const [assistants, setAssistants] = useState<AIAssistantSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [showAccountPopup, setShowAccountPopup] = useState(false);

  const workspaceId = useWorkspaceStore(s => s.activeWorkspaceId);
  // Provider labels, so an assistant served by an app names it instead of the generic "Ứng dụng"
  const providerLabels = usePluginAiProviderLabels();
  const localAi = useLocalAiApp(assistants);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const res = await DataAccessor.getAssistants();
      if (res?.success) setAssistants(res.assistants || []);
    } catch {}
    setLoading(false);
  }, [workspaceId]); // ← re-fetch when switching workspace

  useEffect(() => { loadList(); }, [loadList]);

  if (editingId || creating) {
    return (
      <>
        <AIAssistantDetailPage
          assistantId={editingId}
          onBack={() => { setEditingId(null); setCreating(false); loadList(); }}
        />
        <StoreInstallHost />
      </>
    );
  }

  return (
    <div className="flex flex-col h-full overflow-hidden bg-background">
      {/* Header */}
      <div className="px-6 py-4 border-b border-border flex-shrink-0">
        <div className="flex items-center gap-3">
          <div className="flex-1">
            <h1 className="text-lg font-semibold text-foreground">{trx('<0/> Trợ lý AI', { 0: <BotIcon className="w-4 h-4 inline" /> })}</h1>
            <p className="text-xs text-muted-foreground mt-0.5">
              {tr('Tạo và quản lý trợ lý AI - tùy chỉnh prompt, nạp dữ liệu sản phẩm, file kiến thức')}
            </p>
          </div>
          <button onClick={() => setShowAccountPopup(true)}
            className="px-3 py-2 text-sm rounded-lg transition-colors border text-muted-foreground hover:text-foreground border-input hover:border-border-strong press">{trx('<0/> Gán theo tài khoản', { 0: <UserIcon className="w-4 h-4 inline" /> })}
          </button>
          <button onClick={() => setCreating(true)}
            className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium rounded-lg transition-colors press">
            {tr('+ Tạo trợ lý')}
          </button>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-6">
        {loading ? (
          <PageLoading variant="inline" text={tr('Đang tải trợ lý AI...')} />
        ) : assistants.length === 0 ? (
          <div className="text-center py-20">
            <h3 className="text-lg font-medium text-foreground mb-2">{tr('Chưa có trợ lý AI nào')}</h3>
            <p className="text-sm text-muted-foreground mb-6 max-w-md mx-auto">
              {tr('Tạo trợ lý AI để tự động gợi ý câu trả lời trong chat, hỏi đáp trực tiếp và nhiều hơn nữa')}
            </p>
            {localAi.state === 'install' || localAi.state === 'enable' || localAi.state === 'setup' ? (
              <div className="flex flex-wrap items-center justify-center gap-3">
                <Button size="lg" loading={localAi.busy} onClick={() => void localAi.run()}>
                  {localAi.state === 'install' ? tr('Dùng gói ChatGPT / Claude / Google (không cần API key)') : localAiActionLabel(localAi.state, localAi.percent)}
                </Button>
                <Button size="lg" variant="outline" onClick={() => setCreating(true)}>{tr('Dùng API key (OpenAI, Gemini, DeepSeek…)')}</Button>
              </div>
            ) : (
              <Button size="lg" onClick={() => setCreating(true)}>
                {tr('+ Tạo trợ lý đầu tiên')}
              </Button>
            )}
          </div>
        ) : (
          <>
          <LocalAiSuggestion assistants={assistants} />
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {assistants.map(a => {
              return (
                <button key={a.id}
                  onClick={() => setEditingId(a.id)}
                  className="text-left p-5 rounded-xl border border-border hover:border-blue-500 bg-card hover:bg-muted transition-colors group press-lg"
                >
                  <div className="flex items-start gap-3">
                    <AIPlatformLogo platform={a.platform} size={44} className="rounded-xl" />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="font-medium text-foreground text-sm truncate">{a.name}</span>
                        {a.isDefault && (
                          <span className="text-10 px-1.5 py-0.5 rounded bg-blue-900/50 text-blue-400 font-bold flex-shrink-0">
                            {tr('MẶC ĐỊNH')}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground">{aiAssistantSubtitle(a, providerLabels)}</p>
                    </div>
                  </div>
                  <div className="mt-3 flex items-center justify-between">
                    <span className={`text-xs flex items-center gap-1 ${a.enabled ? 'text-green-400' : 'text-muted-foreground'}`}>
                      <span className={`w-1.5 h-1.5 rounded-full ${a.enabled ? 'bg-green-400' : 'bg-accent'}`}/>
                      {a.enabled ? tr('Đang bật') : tr('Đã tắt')}
                    </span>
                    <span className="text-xs text-blue-400 opacity-0 group-hover:opacity-100 transition-opacity">
                      {tr('Cấu hình →')}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
          </>
        )}
      </div>

      <StoreInstallHost />

      {/* Assignment popup */}
      <AccountAssignmentPopup open={showAccountPopup} onClose={() => setShowAccountPopup(false)} />
    </div>
  );
}
