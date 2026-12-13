/**
 * "Trên Instagram" results of the global search for an Instagram account: Instagram's people search. Opening one starts the DM
 * (the first message creates the chat on Instagram) and adds the conversation to Deplao.
 */
import React from 'react';
import { Spinner } from '@/components/common/PageLoading';
import PeerInitials from '@/components/common/avatars/PeerInitials';
import { useAppStore } from '@/store/app/appStore';
import { igIpc } from '@/lib/instagram/igIpc';
import type { IgParticipant } from '../../../../models/instagram';
import { tr } from '../../../../shared/i18n';

const DEBOUNCE_MS = 500;
const MIN_LENGTH = 2;
const SHOWN = 8;

export default function InstagramPeopleResults({ accountId, query, onOpen }: {
  accountId: string;
  query: string;
  onOpen: (threadId: string, threadType: number, info: { display_name: string; avatar_url: string; channel: 'instagram' }) => void;
}) {
  const [results, setResults] = React.useState<IgParticipant[] | null>(null);
  const [searching, setSearching] = React.useState(false);
  const [opening, setOpening] = React.useState<string | null>(null);
  const [failed, setFailed] = React.useState('');
  const seqRef = React.useRef(0);
  const showNotification = useAppStore(s => s.showNotification);
  const text = query.trim().replace(/^@/, '');

  React.useEffect(() => {
    const seq = ++seqRef.current;
    setFailed('');
    if (text.length < MIN_LENGTH || !accountId) {
      setResults(null);
      setSearching(false);
      return undefined;
    }
    setSearching(true);
    const timer = setTimeout(() => {
      igIpc.searchUsers({ accountId, query: text })
        .then(res => {
          if (seq !== seqRef.current) return;
          if (res?.success) setResults(res.users || []);
          else { setResults([]); setFailed((res as any)?.error || tr('Không tìm được người trên Instagram')); }
        })
        .catch(err => { if (seq === seqRef.current) { setResults([]); setFailed(String(err?.message || err)); } })
        .finally(() => { if (seq === seqRef.current) setSearching(false); });
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [accountId, text]);

  const open = async (person: IgParticipant) => {
    if (opening) return;
    setOpening(person.id);
    try {
      const res = await igIpc.startChat({ accountId, userId: person.id, ...(person.username ? { username: person.username } : {}) });
      if (!res?.success || !res.threadId) {
        showNotification((res as any)?.error || tr('Không mở được cuộc trò chuyện'), 'error');
        return;
      }
      const name = person.fullName || person.username || person.id;
      onOpen(res.threadId, 0, { display_name: name, avatar_url: person.avatarUrl || '', channel: 'instagram' });
    } catch (err: any) {
      showNotification(err?.message || tr('Không mở được cuộc trò chuyện'), 'error');
    } finally {
      setOpening(null);
    }
  };

  if (text.length < MIN_LENGTH) return null;
  if (!searching && results && results.length === 0 && !failed) return null;

  return (
    <div data-ig-people="1">
      <div className="px-3 pt-3 pb-1.5 flex items-center gap-2">
        <span className="text-xs text-foreground/80 font-semibold">{tr('Trên Instagram')}</span>
        {searching && <Spinner size={3} />}
      </div>
      {failed && <p role="alert" className="px-3 pb-2 text-xs text-destructive">{failed}</p>}
      {(results || []).slice(0, SHOWN).map(person => {
        const name = person.fullName || person.username || person.id;
        const second = [person.username ? `@${person.username}` : '', person.isPrivate ? tr('Riêng tư') : ''].filter(Boolean).join(' · ');
        return (
          <button
            key={person.id}
            type="button"
            disabled={!!opening}
            onClick={() => open(person)}
            className="w-full flex items-center gap-3 px-3 py-2 text-left hover:bg-muted transition-colors disabled:opacity-60"
          >
            {person.avatarUrl
              ? <img src={person.avatarUrl} alt="" className="size-9 rounded-full object-cover flex-shrink-0" referrerPolicy="no-referrer" />
              : <PeerInitials name={name} className="size-9 flex-shrink-0" />}
            <div className="min-w-0 flex-1">
              <p className="text-sm text-foreground truncate">{name}</p>
              {second && <p className="text-xs text-muted-foreground truncate">{second}</p>}
            </div>
            {opening === person.id && <Spinner size={3} />}
          </button>
        );
      })}
    </div>
  );
}
