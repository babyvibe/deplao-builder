/**
 * PluginAssistantFields.tsx
 * Parts of the assistant form that exist only for an assistant served by an installed app (plugin): the app's model
 * list, the connection check, and the note that points at the app, where its own rules and limits are set.
 */
import React, { useEffect, useRef, useState } from 'react';
import ipc from '@/lib/ipc';
import { Spinner } from '@/components/common/PageLoading';
import { InfoIcon } from '@/components/common/icons';
import { parsePluginAiRef, type PluginAiModelOption, type PluginAiStatus } from '../../../../shared/ai/pluginAiProvider';
import { tr } from '../../../../shared/i18n';

/**
 * Model select of an assistant on an app provider: the app's default (empty value) plus the models the app lists
 * (ai:pluginModels). `running` is a dependency so the list is read again once the app is turned on.
 */
export function PluginModelSelect({ providerRef, running, value, onChange }: {
  providerRef: string;
  running: boolean;
  value: string;
  onChange: (model: string) => void;
}) {
  const [models, setModels] = useState<PluginAiModelOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setModels([]);
    setError('');
    if (!parsePluginAiRef(providerRef)) {
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    Promise.resolve(ipc.ai?.pluginModels?.(providerRef))
      .then(res => {
        if (!alive) return;
        if (res?.success) setModels(res.models || []);
        else setError(res?.error || '');
      })
      .catch((e: any) => { if (alive) setError(e?.message || ''); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [providerRef, running]);

  // A saved model the app no longer lists (or a list that failed to load) stays selectable, so saving does not change it silently.
  const unlisted = !!value && !models.some(m => m.value === value);

  return (
    <div>
      <label className="block text-xs text-muted-foreground mb-1">{tr('Trợ lý của ứng dụng')}</label>
      <select value={value} onChange={e => onChange(e.target.value)}
        className="w-full bg-muted border border-input rounded-lg px-3 py-2 text-sm text-foreground focus:outline-none focus:border-blue-500">
        <option value="">{tr('Mặc định của ứng dụng')}</option>
        {unlisted && <option value={value}>{value}</option>}
        {models.map(m => (
          <option key={m.value} value={m.value}>{m.label}</option>
        ))}
      </select>
      {loading && <p className="text-[10px] text-muted-foreground mt-1">{tr('Đang tải danh sách...')}</p>}
      {!loading && error && <p className="text-[10px] text-amber-400 mt-1">{tr('Không tải được danh sách: {{message}}', { message: error })}</p>}
    </div>
  );
}

/** One line for the state an app reports: "Sẵn sàng · account · plan · note", or why it is not ready. */
export function describePluginStatus(status: PluginAiStatus): { ready: boolean; text: string } {
  const parts = status.ready
    ? [tr('Sẵn sàng'), status.account, status.plan, status.message]
    : [status.message || tr('Chưa sẵn sàng'), status.account, status.plan];
  return { ready: !!status.ready, text: parts.filter(Boolean).join(' · ') };
}

type Check =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'done'; ready: boolean; text: string }
  | { state: 'failed'; text: string };

/**
 * "Kiểm tra kết nối" with a status dot (ai:pluginStatus, works before the assistant is saved) and the note that opens the app.
 * Without `onOpenApp` (a workspace that has no apps of its own) the note stays and its link goes.
 */
export function PluginConnectionBox({ providerRef, onOpenApp }: { providerRef: string; onOpenApp?: () => void }) {
  const [check, setCheck] = useState<Check>({ state: 'idle' });
  const runId = useRef(0);

  // A result belongs to one provider: choosing another one starts over, and an answer still on its way is dropped.
  useEffect(() => {
    runId.current += 1;
    setCheck({ state: 'idle' });
  }, [providerRef]);

  const run = async () => {
    const id = ++runId.current;
    setCheck({ state: 'checking' });
    let next: Check;
    try {
      const res = await ipc.ai?.pluginStatus?.(providerRef);
      next = res?.success && res.status
        ? { state: 'done', ...describePluginStatus(res.status) }
        : { state: 'failed', text: res?.error || tr('Không kiểm tra được') };
    } catch (e: any) {
      next = { state: 'failed', text: e?.message || tr('Không kiểm tra được') };
    }
    if (id === runId.current) setCheck(next);
  };

  const dot = check.state === 'done' ? (check.ready ? 'bg-green-400' : 'bg-amber-400')
    : check.state === 'failed' ? 'bg-red-400'
    : check.state === 'checking' ? 'bg-accent animate-pulse'
    : 'bg-accent';
  const textTone = check.state === 'done' ? (check.ready ? 'text-green-400' : 'text-amber-400')
    : check.state === 'failed' ? 'text-red-400'
    : 'text-muted-foreground';
  const text = check.state === 'idle' ? tr('Chưa kiểm tra')
    : check.state === 'checking' ? tr('Đang kiểm tra...')
    : check.text;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <button type="button" onClick={run} disabled={check.state === 'checking' || !parsePluginAiRef(providerRef)}
          className="px-3 py-1.5 text-xs rounded-lg bg-muted hover:bg-accent text-foreground transition-colors disabled:opacity-50 flex items-center gap-1.5 flex-shrink-0">
          {check.state === 'checking' && <Spinner size={3} />}
          {tr('Kiểm tra kết nối')}
        </button>
        <span role="status" className="flex items-center gap-1.5 text-xs min-w-0">
          <span className={`w-2 h-2 rounded-full flex-shrink-0 ${dot}`} />
          <span className={`${textTone} break-words min-w-0`}>{text}</span>
        </span>
      </div>
      <div className="flex items-start gap-2.5 rounded-lg border border-blue-600/30 bg-blue-600/10 px-3 py-2.5">
        <InfoIcon className="w-4 h-4 text-blue-400 flex-shrink-0 mt-0.5" />
        <p className="flex-1 text-xs text-foreground/80 leading-relaxed">
          {tr('Rules, thư mục code và giới hạn của trợ lý này cài trong ứng dụng.')}
        </p>
        {onOpenApp && (
          <button type="button" onClick={onOpenApp}
            className="flex-shrink-0 text-xs text-blue-400 hover:text-blue-300 transition-colors">
            {tr('Mở ứng dụng →')}
          </button>
        )}
      </div>
    </div>
  );
}
