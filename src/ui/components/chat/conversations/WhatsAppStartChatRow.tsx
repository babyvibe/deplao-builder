/**
 * "Nhắn tin tới +84 912 345 678" row of the global search for a WhatsApp account: the typed text is a phone number, so the
 * row checks it on WhatsApp (wa:startChat) and opens the conversation. A number without WhatsApp shows the error on the row.
 */
import React from 'react';
import { Spinner } from '@/components/common/PageLoading';
import { ChatIcon } from '@/components/common/icons';
import { waIpc, isWaFailure } from '@/lib/whatsapp/waIpc';
import { formatWaDial, looksLikeWaPhone, normalizeWaDialInput } from '../../../../services/whatsapp/contacts/waPhoneInput';
import { tr } from '../../../../shared/i18n';

export default function WhatsAppStartChatRow({ accountId, query, onOpen }: {
  accountId: string;
  query: string;
  onOpen: (threadId: string, threadType: number, info: { display_name: string; avatar_url: string; channel: 'whatsapp' }) => void;
}) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const digits = normalizeWaDialInput(query);
  const valid = looksLikeWaPhone(query);

  // A new number clears the last error
  React.useEffect(() => { setError(''); }, [digits, accountId]);

  if (!valid || !accountId) return null;

  const start = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await waIpc.startChat({ accountId, phone: query });
      if (isWaFailure(res)) { setError(res.error || tr('Không mở được cuộc trò chuyện')); return; }
      onOpen(res.threadId, 0, { display_name: res.displayName || formatWaDial(digits), avatar_url: res.avatarUrl || '', channel: 'whatsapp' });
    } catch (err: any) {
      setError(err?.message || tr('Không mở được cuộc trò chuyện'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-wa-start-chat="1">
      <button
        type="button"
        disabled={busy}
        onClick={() => void start()}
        className="w-full flex items-center gap-3 px-3 py-2.5 text-left hover:bg-muted transition-colors disabled:opacity-60"
      >
        <span className="size-9 rounded-full bg-primary/10 text-primary flex items-center justify-center flex-shrink-0">
          <ChatIcon className="size-4" />
        </span>
        <span className="min-w-0 flex-1 text-sm text-foreground truncate">
          {tr('Nhắn tin tới {{phone}}', { phone: formatWaDial(digits) })}
        </span>
        {busy && <Spinner size={3} />}
      </button>
      {error && <p role="alert" className="px-3 pb-2 text-xs text-destructive">{error}</p>}
    </div>
  );
}
