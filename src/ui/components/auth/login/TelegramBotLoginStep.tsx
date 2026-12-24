/**
 * TelegramBotLoginStep.ts - Telegram Bot login component
 * Enter botToken → validate getMe → create account + start polling → its menu is synced (TelegramBotConnected)
 */

import React, { Suspense, useState } from 'react';
import ipc from '@/lib/ipc';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useAppStore } from '@/store/app/appStore';
import { createDefaultLabels } from '@/lib/labels/defaultLabels';
import { Spinner } from '@/components/common/PageLoading';
import { CheckIcon, CheckCircleIcon, AlertIcon, BotIcon } from '@/components/common/icons';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { Input } from '@/components/ui';
import type { ConnectedBot } from './TelegramBotConnected';

/** Loaded once a bot is added: the menu needs the workflow rules, which the first screen of the app does without. */
const TelegramBotConnected = React.lazy(() => import('./TelegramBotConnected'));

interface Props {
  onSuccess: () => void;
  onBack: () => void;
}

export default function TelegramBotLoginStep({ onSuccess, onBack }: Props) {
  const [botToken, setBotToken] = useState('');
  const [validating, setValidating] = useState(false);
  const [botInfo, setBotInfo] = useState<any>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [connected, setConnected] = useState<ConnectedBot | null>(null);
  const { showNotification } = useAppStore();
  const addAccount = useAccountStore(s => s.addAccount);

  const handleValidate = async () => {
    if (!botToken.trim()) {
      setError(tr('Vui lòng nhập Bot Token'));
      return;
    }
    setValidating(true);
    setError('');
    setBotInfo(null);

    try {
      const res = await ipc.telegram?.validateBot(botToken.trim());
      if (res?.success && res.bot) {
        setBotInfo(res.bot);
      } else {
        setError(res?.error || tr('Token không hợp lệ'));
      }
    } catch (err: any) {
      setError(err.message || tr('Lỗi kết nối'));
    } finally {
      setValidating(false);
    }
  };

  const handleSave = async () => {
    if (!botInfo) return;
    setSaving(true);

    try {
      const accountId = String(botInfo.id);
      
      // Add account to store
      addAccount({
        zalo_id: accountId,
        full_name: botInfo.first_name || 'Telegram Bot',
        avatar_url: '',
        phone: '',
        username: botInfo.username || '',
        imei: '',
        cookies: botToken.trim(),  // Store bot token in cookies field for reconnect
        user_agent: '',
        channel: 'telegram_bot',
      } as any);

      // Save to database via IPC (persist across restarts)
      try {
        await ipc.db?.saveAccount?.({
          zalo_id: accountId,
          full_name: botInfo.first_name || 'Telegram Bot',
          avatar_url: '',
          phone: '',
          username: botInfo.username || '',
          imei: '',
          cookies: botToken.trim(),  // Store bot token in cookies field for reconnect
          user_agent: '',
          is_active: 1,
          created_at: new Date().toISOString(),
          channel: 'telegram_bot',
        } as any);
      } catch (e) {
        console.warn('[TelegramBotLogin] Failed to save account to DB:', e);
      }

      // Start bot polling
      const startRes = await ipc.telegram?.startBot({
        accountId,
        botToken: botToken.trim(),
        botUsername: botInfo.username || '',
        botFirstName: botInfo.first_name || '',
      });

      // Update account status in store (startBot emits event:connected, but set it directly too)
      const { updateAccountStatus, updateListenerActive } = useAccountStore.getState();
      if (startRes?.success) {
        updateAccountStatus(accountId, true, true);
        updateListenerActive(accountId, true);
      }

      // Create default labels for new Telegram bot account
      await createDefaultLabels(accountId);

      setConnected({
        accountId,
        name: botInfo.username ? `@${botInfo.username}` : botInfo.first_name || 'Telegram Bot',
        ...(startRes?.success ? {} : { problem: startRes?.error || tr('Bot chưa nhận được tin nhắn. Bấm kết nối lại ở danh sách tài khoản.') }),
      });
    } catch (err: any) {
      showNotification(tr('Lỗi: {{v1}}', { v1: (err.message || tr('Không thể lưu')) }), 'error');
    } finally {
      setSaving(false);
    }
  };

  if (connected) {
    return (
      <Suspense fallback={<div className="flex justify-center p-10"><Spinner /></div>}>
        <TelegramBotConnected bot={connected} onDone={onSuccess} />
      </Suspense>
    );
  }

  return (
    <div className="p-6 space-y-4">
      {/* Instructions */}
      <div className="bg-blue-900/20 border border-blue-700/30 rounded-xl p-4">
        <p className="text-blue-300 text-xs font-semibold mb-2 flex items-center gap-1.5"><BotIcon className="size-3.5 shrink-0" />{tr('Tạo Bot Telegram')}</p>
        <ol className="text-blue-400 text-11 space-y-1.5 list-decimal list-inside leading-relaxed">
          <li>{trx('Mở Telegram, tìm <0>@BotFather</0>', { 0: <strong /> })}</li>
          <li>{trx('Gửi lệnh <0>/newbot</0> và làm theo hướng dẫn', { 0: <strong /> })}</li>
          <li>{trx('Copy <0>Bot Token</0> (dạng: <1>123456:ABC-DEF...</1>)', { 0: <strong />, 1: <code className="bg-card px-1 rounded" /> })}</li>
          <li>{tr('Dán vào bên dưới và nhấn "Kiểm tra"')}</li>
        </ol>
      </div>

      {/* Token input */}
      <div>
        <label className="text-foreground/80 text-xs font-medium mb-1.5 block">{tr('Bot Token')}</label>
        <Input
          type="text"
          value={botToken}
          onChange={e => { setBotToken(e.target.value); setError(''); setBotInfo(null); }}
          placeholder="7123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw"
          className="w-full"
          disabled={validating || saving}
        />
      </div>

      {/* Error */}
      {error && (
        <div className="flex items-center gap-2 text-red-400 text-xs">
          <AlertIcon className="w-4 h-4 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Bot info after validation */}
      {botInfo && (
        <div className="bg-green-900/20 border border-green-700/30 rounded-xl p-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-green-600/30 flex items-center justify-center">
              <CheckIcon className="w-5 h-5 text-green-400" />
            </div>
            <div>
              <p className="text-sm font-semibold">
                @{botInfo.username || tr('unknown')}
              </p>
              <p className="text-xs">{botInfo.first_name}</p>
            </div>
          </div>
          <p className="text-green-800 text-14 mt-3 flex items-start gap-1.5">
            <CheckCircleIcon className="size-4 shrink-0 mt-0.5" />
            <span>{tr('Bot hợp lệ! Nhấn "Kết nối" để thêm vào app.')}</span>
          </p>
        </div>
      )}

      {/* Warning */}
      <div className="bg-yellow-900/20 border border-yellow-700/30 rounded-xl p-3">
        <p className="text-yellow-300 text-11 leading-relaxed flex items-start gap-1.5">
          <AlertIcon className="size-3.5 shrink-0 mt-0.5" />
          <span>{trx('<0>Lưu ý:</0> Bot chỉ thấy tin nhắn từ lúc khách bấm "Start" trở đi, không có lịch sử cũ. Nếu dùng trong nhóm, cần tắt Privacy Mode ở BotFather để bot thấy hết tin nhắn.', { 0: <strong /> })}</span>
        </p>
      </div>

      {/* Actions */}
      <div className="flex gap-3 pt-2">
        <button
          onClick={onBack}
          className="flex-1 px-4 py-2.5 bg-muted hover:bg-accent text-foreground/80 text-sm rounded-lg transition-colors press"
        >
          {tr('Quay lại')}
        </button>
        {!botInfo ? (
          <button
            onClick={handleValidate}
            disabled={!botToken.trim() || validating}
            className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 bg-blue-600 hover:bg-blue-500 text-white text-sm rounded-lg transition-colors disabled:opacity-50 press"
          >
            {validating ? <>{trx('<0/> Đang kiểm tra...', { 0: <Spinner size={4} /> })}</> : tr('Kiểm tra Token')}
          </button>
        ) : (
          <button
            onClick={handleSave}
            disabled={saving}
            className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 bg-green-600 hover:bg-green-500 text-white text-sm rounded-lg transition-colors disabled:opacity-50 press"
          >
            {saving ? <>{trx('<0/> Đang lưu...', { 0: <Spinner size={4} /> })}</> : tr('Kết nối Bot')}
          </button>
        )}
      </div>
    </div>
  );
}
