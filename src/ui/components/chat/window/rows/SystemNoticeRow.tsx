/**
 * System message / group event (joined / left group, renamed…, Telegram: pinned message): a line in the middle of the window, member names with a
 * small avatar, clickable to open the profile. A draw function (not a component) → keeps the same key / element tree of the row as the old version.
 * Messenger poll vote line: the newest line of each poll shows the up-to-date poll card under it (like Messenger), older ones link to the poll.
 * Facebook Page: a line about the ad, post or comment the messages came from has it above the line (FbpSourceCard).
 */
import React from 'react';
import PeerInitials from '@/components/common/avatars/PeerInitials';
import { PushPinIcon } from '@/components/common/icons';
import FacebookPollBubble from '../../facebook/FacebookPollBubble';
import FbpSourceCard from '../../facebookPage/FbpSourceCard';
import { pollPersonResolver } from './pollPeople';
import { fbPollUpdateFromAttachments } from '../../../../../shared/facebook/facebookSpecialMessages';
import { noticeWords, sourceEntryOf, sourceKindOf } from '../../../../../shared/facebookPage/messageSource';
import { tr } from '../../../../../shared/i18n';
import { isFacebookPage } from '@/lib/channels/channelHelper';
import { cn } from '@/lib/cn';
import { toLocalMediaUrl } from '@/lib/media/localMedia';
import { openChatLink } from '@/lib/chat/links/chatLinks';
import type { MessageRowContext, RowLocals } from './rowContext';

export function renderSystemNoticeRow(
  ctx: MessageRowContext,
  { msg, idx, daySeparator, isTelegramPinnedNotice }: Pick<RowLocals, 'msg' | 'idx' | 'daySeparator' | 'isTelegramPinnedNotice'>,
): React.ReactNode {
  const { setUserProfilePopup, fbPollCardRows, findMsgById, activeAccountId, activeThreadId, activeContact, handleScrollToMsg } = ctx;
  const pollRef = fbPollUpdateFromAttachments(msg.attachments);
  const pollCardMsgId = pollRef ? fbPollCardRows?.get(String(msg.msg_id)) : undefined;
  const pollMsg = pollCardMsgId ? findMsgById(pollCardMsgId) : undefined;
  const showPollCard = !!pollMsg && pollMsg.msg_type === 'fb.poll';
  // Parse updateMembers from attachments if present
  let sysMembers: Array<{id: string; dName: string; avatar: string}> = [];
  // Instagram notice about a post / comment ("… See post"): the link it points to. Facebook Page: the link of a line about no post, with its name
  let noticeLink = '';
  let linkName = '';
  try {
    const att = typeof msg.attachments === 'string' ? JSON.parse(msg.attachments) : (msg.attachments || []);
    if (Array.isArray(att) && att.length > 0 && att[0]?.id) sysMembers = att;
    const admin = Array.isArray(att) ? att.find((a: any) => a?.type === 'ig.admin') : null;
    const first = Array.isArray(admin?.links) ? String(admin.links[0] || '') : '';
    if (/^https?:\/\//i.test(first)) noticeLink = first;
  } catch {}

  const onPage = isFacebookPage(msg.channel || activeContact?.channel);
  const source = onPage ? sourceEntryOf(msg.attachments) : null;
  const sourceKind = onPage ? source?.kind || sourceKindOf(msg.content) : '';
  if (source && !sourceKind && /^https?:\/\//i.test(source.url)) [noticeLink, linkName] = [source.url, source.title || ''];
  const words = onPage ? noticeWords(msg.content, activeContact?.display_name) : msg.content;

  // Build inline content: avatar + name before each member
  const renderSysContent = () => {
    if (!sysMembers.length) return <>{words}</>;
    let remaining = msg.content as string;
    const parts: React.ReactNode[] = [];
    sysMembers.forEach((m, mi) => {
      const name = m.dName;
      if (!name) return;
      const nameIdx = remaining.indexOf(name);
      if (nameIdx === -1) return;
      // Text before the name
      if (nameIdx > 0) parts.push(<span key={`pre-${mi}`}>{remaining.slice(0, nameIdx)}</span>);
      // Small avatar + clickable name inline
      parts.push(
        <button
          key={m.id}
          onClick={(e) => setUserProfilePopup({ userId: m.id, x: e.clientX, y: e.clientY })}
          className="inline-flex items-center gap-1 align-middle font-medium text-foreground hover:text-foreground hover:underline transition-colors"
        >
          {m.avatar ? (
            <img src={toLocalMediaUrl(m.avatar)} alt={name} className="w-4 h-4 rounded-full object-cover inline-block flex-shrink-0" onError={e => { (e.target as HTMLImageElement).style.display='none'; }} />
          ) : (
            <PeerInitials id={m.id} name={name} single className="w-4 h-4 text-8" />
          )}
          <span>{name}</span>
        </button>
      );
      remaining = remaining.slice(nameIdx + name.length);
    });
    if (remaining) parts.push(<span key="tail">{remaining}</span>);
    return <>{parts}</>;
  };

  return (
    <React.Fragment key={msg.msg_id}>
      {daySeparator}
      {sourceKind && (
        <div className="mt-3 flex justify-center px-4">
          <FbpSourceCard accountId={activeAccountId || ''} threadId={String(msg.thread_id || activeThreadId || '')} msgId={String(msg.msg_id)} kind={sourceKind} entry={source} />
        </div>
      )}
      <div className="flex justify-center my-2 px-4">
        {/* Text flows as one paragraph (a name keeps its place in a long line); a single line still reads as a pill */}
        <span className="text-11 text-foreground bg-card border border-border px-3 py-1.5 rounded-2xl text-center max-w-sm leading-relaxed inline-block shadow-sm">
          {isTelegramPinnedNotice && <span aria-hidden="true" className="mr-1 inline-flex align-[-0.125em]"><PushPinIcon className="size-[1em]" /></span>}
          {renderSysContent()}
          {noticeLink && (
            <button
              type="button"
              onClick={() => { openChatLink(noticeLink, { accountId: activeAccountId || undefined }); }}
              title={noticeLink}
              aria-label={tr('Mở liên kết')}
              className={cn('ml-1 text-primary hover:underline', !linkName && 'inline-flex items-center align-middle')}
            >
              {linkName}
              <svg className={cn('size-3', linkName && 'ml-1 inline align-[-0.125em]')} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6" /><polyline points="15 3 21 3 21 9" /><line x1="10" y1="14" x2="21" y2="3" /></svg>
            </button>
          )}
          {pollRef && !showPollCard && (
            <button
              type="button"
              onClick={() => { void handleScrollToMsg(pollRef.poll_msg_id); }}
              className="ml-1 font-medium text-primary hover:underline"
            >
              {tr('Xem bình chọn')}
            </button>
          )}
        </span>
      </div>
      {showPollCard && (
        <div className="flex justify-center px-4 mb-2">
          <div className="rounded-2xl border border-border bg-card shadow-sm">
            <FacebookPollBubble msg={pollMsg} isSent={!!pollMsg.is_sent} accountId={activeAccountId || ''} threadId={activeThreadId || ''}
              getPerson={pollPersonResolver(ctx)} />
          </div>
        </div>
      )}
    </React.Fragment>
  );
}
