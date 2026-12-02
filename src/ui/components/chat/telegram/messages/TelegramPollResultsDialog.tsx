/**
 * Who voted in a Telegram public poll, like "Xem kết quả" in the Telegram app: every option with its share and the people who chose it.
 * Read from Telegram one option after another (telegramUser:getPollVoters → messages.getPollVotes), a page each; "Xem thêm" asks for
 * the next page of that option. The account itself shows as "Bạn".
 */
import React from 'react';
import ipc from '@/lib/ipc';
import { toLocalMediaUrl } from '@/lib/media/localMedia';
import { useAccountStore } from '@/store/accounts/accountStore';
import { Dialog, DialogBody, DialogClose, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { CheckIcon } from '@/components/common/icons';
import { PollVoterAvatar, type PollPerson } from '../../polls/PollVoterAvatar';
import { tr } from '../../../../../shared/i18n';

export type PollResultsOption = { text: string; option: string; voters: number; chosen: boolean; correct: boolean };

type VoterRow = { id: string; name: string; avatar: string };
type OptionVoters = { voters: VoterRow[]; nextOffset?: string; loading: boolean; loaded: boolean; error?: string };

const PAGE_SIZE = 20;

export default function TelegramPollResultsDialog({
  open, onOpenChange, accountId, chatId, messageId, question, options, total, quiz, getPerson,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accountId: string;
  chatId: string;
  messageId: string;
  question: string;
  options: PollResultsOption[];
  total: number;
  quiz: boolean;
  /** Names and pictures Deplao already has (contacts, group members), used when Telegram's answer has no picture. */
  getPerson?: (id: string) => PollPerson;
}) {
  const [byOption, setByOption] = React.useState<Record<string, OptionVoters>>({});
  const accountAvatar = useAccountStore(s => s.accounts.find(account => account.zalo_id === accountId)?.avatar_url || '');
  const optionsRef = React.useRef(options);
  optionsRef.current = options;

  const load = React.useCallback(async (option: string, offset?: string) => {
    setByOption(prev => ({ ...prev, [option]: { ...(prev[option] || { voters: [], loaded: false }), loading: true, error: undefined } }));
    let res: { success: boolean; voters?: VoterRow[]; nextOffset?: string; error?: string } | undefined;
    try {
      res = await ipc.telegramUser?.getPollVoters?.({ accountId, chatId, messageId, option, offset, limit: PAGE_SIZE });
    } catch (err: any) {
      res = { success: false, error: err?.message };
    }
    setByOption((prev) => {
      const current = prev[option] || { voters: [], loaded: false, loading: false };
      if (!res?.success) {
        return { ...prev, [option]: { ...current, loading: false, error: res?.error || tr('Không tải được danh sách bình chọn') } };
      }
      const seen = new Set(offset ? current.voters.map(voter => voter.id) : []);
      const page = (res.voters || []).filter(voter => !seen.has(voter.id)).map(voter => ({ id: voter.id, name: voter.name, avatar: voter.avatar }));
      return {
        ...prev,
        [option]: { voters: offset ? [...current.voters, ...page] : page, nextOffset: res.nextOffset, loading: false, loaded: true },
      };
    });
  }, [accountId, chatId, messageId]);

  // Opening: the first page of each option that has votes, one request at a time (gentle on Telegram's limits)
  React.useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setByOption({});
    void (async () => {
      for (const option of optionsRef.current) {
        if (cancelled) return;
        if (option.voters > 0 && option.option) await load(option.option);
      }
    })();
    return () => { cancelled = true; };
  }, [open, load]);

  const personOf = (voter: VoterRow): PollPerson => {
    if (voter.id === accountId) return { id: voter.id, name: tr('Bạn'), avatar: toLocalMediaUrl(accountAvatar) };
    const known = getPerson?.(voter.id);
    return {
      id: voter.id,
      name: voter.name && voter.name !== voter.id ? voter.name : (known?.name || voter.id),
      avatar: toLocalMediaUrl(voter.avatar) || known?.avatar || '',
    };
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} size="sm">
      <DialogHeader>
        <div className="min-w-0">
          <DialogTitle>{tr('Kết quả bình chọn')}</DialogTitle>
          <DialogDescription className="break-words">{question}</DialogDescription>
        </div>
        <DialogClose />
      </DialogHeader>
      <DialogBody className="space-y-4 pb-5">
        {options.map((option, index) => {
          const percentage = total > 0 ? Math.round(option.voters / total * 100) : 0;
          const state = byOption[option.option];
          const remaining = Math.max(0, option.voters - (state?.voters.length || 0));
          return (
            <section key={`${option.option || option.text}-${index}`}>
              <div className="flex items-baseline gap-2 border-b border-border pb-1.5">
                <span className={`min-w-0 flex-1 break-words text-sm font-semibold ${quiz && option.correct ? 'text-emerald-500' : ''}`}>
                  {option.text}
                </span>
                {option.chosen && <CheckIcon className="h-3.5 w-3.5 flex-none self-center text-primary" />}
                <span className="flex-none text-xs tabular-nums text-muted-foreground">
                  {percentage}% · {tr('{{count}} người bình chọn', { count: option.voters })}
                </span>
              </div>
              {option.voters === 0 ? (
                <p className="py-2 text-xs text-muted-foreground">{tr('Chưa có ai chọn')}</p>
              ) : (
                <ul className="py-1">
                  {(state?.voters || []).map((voter) => {
                    const person = personOf(voter);
                    return (
                      <li key={voter.id} className="flex items-center gap-2.5 py-1.5">
                        <PollVoterAvatar person={person} className="h-8 w-8 text-xs" />
                        <span className="min-w-0 flex-1 truncate text-sm">{person.name}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
              {state?.loading && (
                <span className="ml-1 inline-block h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent" aria-hidden="true" />
              )}
              {state?.error && !state.loading && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-destructive">
                  <span>{state.error}</span>
                  <button
                    type="button"
                    onClick={() => load(option.option, state.loaded ? state.nextOffset : undefined)}
                    className="font-medium text-primary hover:underline"
                  >
                    {tr('Thử lại')}
                  </button>
                </div>
              )}
              {state?.loaded && !state.loading && !state.error && !!state.nextOffset && remaining > 0 && (
                <button
                  type="button"
                  onClick={() => load(option.option, state.nextOffset)}
                  className="text-xs font-medium text-primary hover:underline"
                >
                  {tr('Xem thêm')} ({remaining})
                </button>
              )}
            </section>
          );
        })}
      </DialogBody>
    </Dialog>
  );
}
