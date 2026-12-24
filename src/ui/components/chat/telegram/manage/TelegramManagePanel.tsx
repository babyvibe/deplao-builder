/**
 * "Quản lý nhóm" / "Quản lý kênh" of a Telegram group: a home page and the pages opened from it, one on top of the other. Pages below
 * stay mounted and hidden, so going back finds the same place in the list. Personal and bot accounts use the same screen; what an
 * account may not change is not listed.
 */
import React, { useRef, useState } from 'react';
import { useTelegramManage } from '@/hooks/telegram/useTelegramManage';
import { olderBossAccess } from '@/lib/telegram/manageSettings';
import { useChatStore } from '@/store/chat/chatStore';
import { tr } from '../../../../../shared/i18n';
import AdminLogPage from './AdminLogPage';
import AdminsPage from './AdminsPage';
import DiscussionPage from './DiscussionPage';
import InviteLinksPage from './InviteLinksPage';
import JoinRequestsPage from './JoinRequestsPage';
import ManageHome from './ManageHome';
import PermissionsPage from './PermissionsPage';
import ReactionsPage from './ReactionsPage';
import RestrictedPage from './RestrictedPage';
import {
  ManageFailed, ManagePage, ManageSkeleton, type ManagePageProps, type ReadyManageView, type TelegramManagePageName,
} from './manageUi';

function RestrictedPeoplePage(props: ManagePageProps) {
  return <RestrictedPage {...props} kind="restricted" />;
}

function RemovedPeoplePage(props: ManagePageProps) {
  return <RestrictedPage {...props} kind="removed" />;
}

const PAGES: Record<TelegramManagePageName, React.ComponentType<ManagePageProps>> = {
  permissions: PermissionsPage,
  admins: AdminsPage,
  restricted: RestrictedPeoplePage,
  removed: RemovedPeoplePage,
  links: InviteLinksPage,
  requests: JoinRequestsPage,
  reactions: ReactionsPage,
  discussion: DiscussionPage,
  log: AdminLogPage,
};

export default function TelegramManagePanel({ accountId, chatId, channel, onBack, asModal, initialPage }: {
  accountId: string;
  chatId: string;
  /** Kind of account: `telegram_user` or `telegram_bot`. */
  channel: string;
  onBack: () => void;
  asModal?: boolean;
  /** Opened straight at one page: its back button leaves the screen. */
  initialPage?: TelegramManagePageName;
}) {
  const view = useTelegramManage({ accountId, chatId, channel }, { maxAgeMs: 0 });
  const [stack, setStack] = useState<TelegramManagePageName[]>(initialPage ? [initialPage] : []);
  /** What had the keyboard focus when a page was opened, to give it back. */
  const openers = useRef<Array<Element | null>>([]);
  const knownType = useChatStore((state) => state.contacts[accountId]?.find((contact) => contact.contact_id === chatId)?.telegram_peer_type);

  const { settings } = view;
  const title = (settings?.peerType ?? knownType) === 'channel' ? tr('Quản lý kênh') : tr('Quản lý nhóm');
  const ready = settings && view.manage && view.access ? (view as ReadyManageView) : null;

  const open = (page: TelegramManagePageName) => {
    openers.current.push(document.activeElement);
    setStack((pages) => [...pages, page]);
  };
  const back = () => {
    if (initialPage && stack.length === 1) {
      onBack();
      return;
    }
    setStack((pages) => pages.slice(0, -1));
    const opener = openers.current.pop();
    if (opener instanceof HTMLElement) requestAnimationFrame(() => opener.focus({ preventScroll: true }));
  };

  return (
    <div className={asModal ? 'flex h-full w-full flex-col' : 'flex h-full w-72 flex-shrink-0 flex-col border-l border-border bg-card'}>
      {!initialPage && settings && (
        <ManageHome view={view} settings={settings} access={view.access ?? olderBossAccess(settings)} title={title} hidden={!!stack.length}
          onBack={onBack} onOpen={open} onDeleted={onBack} />
      )}
      {ready && stack.map((page, index) => {
        const Page = PAGES[page];
        return <Page key={page} view={ready} hidden={index < stack.length - 1} onBack={back} onOpen={open} />;
      })}
      {(!settings || (initialPage && !ready)) && (
        <ManagePage title={title} onBack={onBack}>
          {view.error ? <ManageFailed error={view.error} onRetry={() => void view.reload()} /> : <ManageSkeleton rows={6} />}
        </ManagePage>
      )}
    </div>
  );
}
