/**
 * WhatsApp poll: question, options with the share of votes, tap to vote through waIpc.votePoll (like the Telegram poll).
 * The result comes back as a message update; until then the tap shows at once (optimistic) and is undone if the vote fails.
 */
import React from 'react';
import { tr } from '../../../../shared/i18n';
import { useAppStore } from '@/store/app/appStore';
import { waIpc, isWaFailure } from '@/lib/whatsapp/waIpc';
import { getWaPoll, nextPollSelection, pollShare } from './waMessageView';

export default function WaPollBubble({ msg, isSent }: { msg: any; isSent: boolean }) {
  const poll = React.useMemo(() => getWaPoll(msg), [msg.attachments]);
  const serverChosen = React.useMemo(() => (poll?.answers || []).filter((a) => a.chosen).map((a) => a.option), [poll]);
  const [local, setLocal] = React.useState<string[] | null>(null);
  const [busy, setBusy] = React.useState(false);
  // A new result from the server replaces the optimistic choice
  React.useEffect(() => { setLocal(null); }, [serverChosen.join('\u0001')]);

  if (!poll) return <span className="text-sm">{msg.content}</span>;
  const chosen = local ?? serverChosen;

  const vote = async (option: string) => {
    if (busy) return;
    const next = nextPollSelection(poll, chosen, option);
    setLocal(next);
    setBusy(true);
    try {
      const res = await waIpc.votePoll({
        accountId: msg.owner_zalo_id, threadId: msg.thread_id, msgId: String(msg.msg_id),
        senderId: msg.sender_id, fromMe: !!isSent, options: next,
      });
      if (isWaFailure(res)) throw new Error(res.error);
    } catch (e: any) {
      setLocal(null);
      useAppStore.getState().showNotification(tr('Không bình chọn được: {{v1}}', { v1: e?.message || e }), 'error');
    } finally {
      setBusy(false);
    }
  };

  // The tap is counted at once: add / remove my vote in the totals
  const countOf = (option: string, voters: number, wasChosen: boolean): number => {
    const nowChosen = chosen.includes(option);
    return voters + (nowChosen && !wasChosen ? 1 : 0) - (!nowChosen && wasChosen ? 1 : 0);
  };
  const rows = poll.answers.map((a) => ({ ...a, count: Math.max(0, countOf(a.option, a.voters, a.chosen)) }));
  const voters = local ? Math.max(0, poll.total_voters + (local.length > 0 && serverChosen.length === 0 ? 1 : 0) - (local.length === 0 && serverChosen.length > 0 ? 1 : 0)) : poll.total_voters;

  return (
    <div className="w-72 max-w-full">
      <p className="font-semibold text-sm break-words">{poll.question}</p>
      <p className="text-11 opacity-70 mb-1.5">{poll.multiple_choice && poll.selectable_count !== 1 ? tr('Chọn một hoặc nhiều đáp án') : tr('Chọn một đáp án')}</p>
      <div className="flex flex-col gap-1.5">
        {rows.map((row) => {
          const picked = chosen.includes(row.option);
          const share = pollShare(row.count, voters);
          return (
            <button key={row.option} type="button" disabled={busy} onClick={() => void vote(row.option)}
              aria-pressed={picked}
              className="relative w-full min-w-0 overflow-hidden rounded-md border border-border-strong text-left disabled:opacity-70 active:scale-[0.97] transition-transform">
              <span className={`absolute inset-y-0 left-0 ${picked ? 'bg-primary/30' : 'bg-foreground/10'}`} style={{ width: `${Math.round(share * 100)}%` }} />
              <span className="relative flex items-center gap-2 px-2.5 py-1.5">
                <span className={`flex size-4 shrink-0 items-center justify-center rounded-full border ${picked ? 'bg-primary border-primary text-primary-foreground' : 'border-border-strong'}`}>
                  {picked && <svg className="size-2.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="4"><polyline points="20 6 9 17 4 12" /></svg>}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm">{row.text}</span>
                <span className="shrink-0 text-xs tabular-nums opacity-80">{row.count}</span>
              </span>
            </button>
          );
        })}
      </div>
      <p className="mt-1.5 text-11 opacity-70">{tr('{{count}} người đã bình chọn', { count: voters })}</p>
    </div>
  );
}
