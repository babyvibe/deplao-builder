/**
 * First page of the management screen: how the group looks to others, its members, its settings, and at the end what cannot be undone.
 * Only what this account may change is listed (shared/telegram/groupManage.ts, telegramManageAccess).
 */
import React, { useState } from 'react';
import { FormField, SegmentedControl, Select } from '@/components/ui';
import { showConfirm, showConfirmChoice } from '@/components/common/ConfirmDialog';
import {
  CrownIcon, EyeOffIcon, HistoryIcon, KeyIcon, MessageSquareIcon, ShieldIcon, SmileIcon, TrashIcon, UsersIcon, XCircleIcon,
} from '@/components/common/icons';
import ipc from '@/lib/ipc';
import { answered } from '@/hooks/telegram/usePagedList';
import { permissionCountText, reactionSummary } from '@/lib/telegram/manageSettings';
import { openConversation } from '@/lib/chat/conversations/openConversation';
import { useChatStore } from '@/store/chat/chatStore';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import {
  isTelegramSupergroup, telegramPeriodLabel, type TelegramSettingName,
} from '../../../../../shared/telegram/groupManage';
import { TELEGRAM_TTL_OPTIONS } from '../../../../../shared/telegram/telegramQuickModel';
import { tr, trc } from '../../../../../shared/i18n';
import MemberPicker from './MemberPicker';
import { AboutSection, LinksSection, TypeSection, type ManageSectionProps } from './ProfileSections';
import TransferOwnershipDialog from './TransferOwnershipDialog';
import {
  ManageHint, ManageNavRow, ManagePage, ManageSection, ManageToggle, SavedNote, SaveFailed,
  type ReadyManageView, type TelegramManagePageName,
} from './manageUi';
import { notify, type ManagedPerson } from './memberActions';

type OpenPage = (page: TelegramManagePageName) => void;

export default function ManageHome({ view, settings, access, title, hidden, onBack, onOpen, onDeleted }: ManageSectionProps & {
  title: string;
  hidden: boolean;
  onBack: () => void;
  onOpen: OpenPage;
  /** The group / channel does not exist any more. */
  onDeleted: () => void;
}) {
  const ready = view.manage && view.access ? (view as ReadyManageView) : null;
  const [picking, setPicking] = useState(false);
  const [owner, setOwner] = useState<ManagedPerson | null>(null);
  return (
    <>
      <ManagePage title={title} onBack={onBack} hidden={hidden || picking}>
        {view.error && (
          <ManageSection>
            <p role="alert" className="text-13 leading-5 text-destructive">
              {tr('Chưa đọc lại được cài đặt: {{error}}', { error: view.error })}
              {' · '}
              <button type="button" className="underline underline-offset-2 hover:no-underline" onClick={() => void view.reload()}>{tr('Thử lại')}</button>
            </p>
          </ManageSection>
        )}
        <AboutSection view={view} settings={settings} access={access} />
        <TypeSection view={view} settings={settings} access={access} />
        <LinksSection view={view} settings={settings} access={access} onOpen={onOpen} />
        {ready && <MembersSection view={ready} onOpen={onOpen} />}
        {ready && <SettingsSection view={ready} onOpen={onOpen} />}
        <DangerSection view={view} settings={settings} access={access} onTransfer={() => setPicking(true)} onDeleted={onDeleted} />
        <Limits view={view} settings={settings} access={access} />
      </ManagePage>
      {picking && !hidden && ready && (
        <MemberPicker view={ready} title={tr('Chọn chủ mới')} admins="show" onBack={() => setPicking(false)} onPick={setOwner}
          hint={settings.peerType === 'channel' ? tr('Người này sẽ có toàn quyền với kênh.') : tr('Người này sẽ có toàn quyền với nhóm.')} />
      )}
      {owner && ready && (
        <TransferOwnershipDialog view={ready} person={owner} onClose={() => setOwner(null)}
          onDone={() => { setOwner(null); setPicking(false); void view.reload(); }} />
      )}
    </>
  );
}

// ─── Members ──────────────────────────────────────────────────────────────────

function MembersSection({ view, onOpen }: { view: ReadyManageView; onOpen: OpenPage }) {
  const { access, manage: { facts, adminsCount, restrictedCount, removedCount } } = view;
  const channel = facts.peerType === 'channel';
  const people = access.restrictedList;
  if (!access.admins.show && !access.permissions.show && !people.show) return null;
  return (
    <ManageSection title={channel ? tr('Người theo dõi') : tr('Thành viên')}>
      <div>
        {access.permissions.show && (
          <ManageNavRow icon={<KeyIcon className="size-4" />} label={tr('Quyền của thành viên')} onClick={() => onOpen('permissions')}
            value={facts.permissions ? permissionCountText(facts.permissions, facts.peerType) : ''} />
        )}
        {access.admins.show && (
          <ManageNavRow icon={<ShieldIcon className="size-4" />} label={trc('trang quản lý nhóm', 'Quản trị viên')} value={adminsCount || ''} onClick={() => onOpen('admins')} />
        )}
        {people.show && isTelegramSupergroup(facts.peerType) && (
          <ManageNavRow icon={<EyeOffIcon className="size-4" />} label={tr('Người bị hạn chế')} value={restrictedCount || ''} disabled={!people.edit} onClick={() => onOpen('restricted')} />
        )}
        {people.show && (
          <ManageNavRow icon={<XCircleIcon className="size-4" />} label={tr('Người bị chặn')} value={removedCount || ''} disabled={!people.edit} onClick={() => onOpen('removed')} />
        )}
      </div>
      {people.show && !people.edit && <ManageHint>{people.reason}</ManageHint>}
    </ManageSection>
  );
}

// ─── Settings ─────────────────────────────────────────────────────────────────

const SHOWN_HERE: readonly TelegramSettingName[] = [
  'historyHidden', 'topics', 'joinRequest', 'joinToSend', 'protectedContent', 'membersHidden', 'antiSpam', 'signatures', 'autoTranslation', 'autoDelete',
];

function autoDeleteLabel(seconds: number): string {
  return TELEGRAM_TTL_OPTIONS.find((option) => option.value === seconds)?.label || tr('Sau {{period}}', { period: telegramPeriodLabel(seconds) });
}

function SettingsSection({ view, onOpen }: { view: ReadyManageView; onOpen: OpenPage }) {
  const { access, saves, change, settings, manage } = view;
  const { facts } = manage;
  const channel = facts.peerType === 'channel';
  const supergroup = isTelegramSupergroup(facts.peerType);
  const linkedTitle = settings.linkedChat?.title || '';

  const switchApproval = async (enabled: boolean) => {
    if (!enabled) {
      change({ setting: 'joinRequest', enabled: false });
      return;
    }
    const { ok, checked } = await showConfirmChoice({
      title: tr('Duyệt từng người xin vào?'),
      message: channel
        ? tr('Người mới phải chờ quản trị viên duyệt. Người đang theo dõi không bị ảnh hưởng.')
        : tr('Người mới phải chờ quản trị viên duyệt. Người đang ở trong nhóm không bị ảnh hưởng.'),
      confirmText: tr('Bật duyệt'),
      variant: 'info',
      option: { label: tr('Áp dụng cho cả link mời đã tạo'), defaultChecked: true },
    });
    if (ok) change({ setting: 'joinRequest', enabled: true, applyToInvites: checked });
  };

  const rows: React.ReactNode[] = [
    access.signatures.show && (
      <ManageToggle key="signatures" label={tr('Ký tên người đăng')} hint={tr('Ghi tên quản trị viên dưới mỗi bài.')} checked={settings.signatures} rule={access.signatures}
        save={saves.signatures} onRetry={change} onChange={(enabled) => change({ setting: 'signatures', enabled })}>
        {settings.signatures && (
          <div className="border-l border-border pl-3">
            <ManageToggle label={tr('Kèm hồ sơ người đăng')} checked={manage.signatureProfiles}
              onChange={(profiles) => change({ setting: 'signatures', enabled: true, profiles })} />
          </div>
        )}
      </ManageToggle>
    ),
    access.autoTranslation.show && (
      <ManageToggle key="autoTranslation" label={tr('Tự động dịch bài đăng')} hint={tr('Người đọc thấy bài bằng ngôn ngữ của họ.')} checked={manage.autoTranslation}
        rule={access.autoTranslation} save={saves.autoTranslation} onRetry={change} onChange={(enabled) => change({ setting: 'autoTranslation', enabled })} />
    ),
    access.history.show && (
      <ManageToggle key="history" label={tr('Người mới xem được tin cũ')} checked={!manage.historyHidden} rule={access.history}
        save={saves.historyHidden} onRetry={change} onChange={(shown) => change({ setting: 'historyHidden', enabled: !shown })} />
    ),
    access.topics.show && (
      <ManageToggle key="topics" label={tr('Chia nhóm thành chủ đề')} hint={tr('Mỗi chủ đề là một luồng chat riêng.')} checked={!!facts.topicsOn} rule={access.topics}
        save={saves.topics} onRetry={change} onChange={(enabled) => change({ setting: 'topics', enabled, tabs: manage.topicTabs })}>
        {facts.topicsOn && (
          <SegmentedControl<'list' | 'tabs'> size="sm" value={manage.topicTabs ? 'tabs' : 'list'} aria-label={tr('Kiểu hiện chủ đề')} className="flex w-full [&>button]:flex-1"
            onValueChange={(layout) => change({ setting: 'topics', enabled: true, tabs: layout === 'tabs' })}
            items={[{ value: 'list', label: tr('Danh sách') }, { value: 'tabs', label: trc('kiểu hiện chủ đề', 'Thẻ') }]} />
        )}
      </ManageToggle>
    ),
    access.joinToSend.show && (
      <ManageToggle key="joinToSend" label={tr('Chỉ thành viên được gửi tin')} hint={tr('Tắt thì ai bình luận dưới bài của kênh cũng được.')} checked={manage.joinToSend}
        rule={access.joinToSend} save={saves.joinToSend} onRetry={change} onChange={(enabled) => change({ setting: 'joinToSend', enabled })} />
    ),
    // In a discussion group people comment without joining: approval means nothing until only members may write
    access.joinRequest.show && (!access.joinToSend.show || manage.joinToSend) && (
      <ManageToggle key="joinRequest" label={channel ? tr('Duyệt người theo dõi mới') : tr('Duyệt thành viên mới')} checked={manage.joinRequest} rule={access.joinRequest}
        save={saves.joinRequest} onRetry={change} onChange={(enabled) => void switchApproval(enabled)} />
    ),
    access.protectedContent.show && (
      <ManageToggle key="protectedContent" label={tr('Chặn sao chép và chuyển tiếp')} checked={manage.protectedContent} rule={access.protectedContent}
        hint={channel ? tr('Không ai chép, lưu hay chuyển tiếp bài của kênh được.') : tr('Không ai chép, lưu hay chuyển tiếp tin trong nhóm được.')}
        save={saves.protectedContent} onRetry={change} onChange={(enabled) => change({ setting: 'protectedContent', enabled })} />
    ),
    access.hideMembers.show && (
      <ManageToggle key="membersHidden" label={tr('Ẩn danh sách thành viên')} hint={tr('Chỉ quản trị viên xem được danh sách.')} checked={manage.membersHidden}
        rule={access.hideMembers} save={saves.membersHidden} onRetry={change} onChange={(enabled) => change({ setting: 'membersHidden', enabled })} />
    ),
    access.antiSpam.show && (
      <ManageToggle key="antiSpam" label={tr('Chống spam mạnh tay')} hint={tr('Telegram tự xoá nhiều tin nghi spam hơn, có thể xoá nhầm.')} checked={manage.antiSpam}
        rule={access.antiSpam} save={saves.antiSpam} onRetry={change} onChange={(enabled) => change({ setting: 'antiSpam', enabled })} />
    ),
    access.autoDelete.show && (
      <div key="autoDelete" className="space-y-1.5">
        <FormField label={tr('Tự xoá tin nhắn')} hint={channel ? tr('Chỉ áp dụng cho bài đăng sau khi đổi.') : tr('Chỉ áp dụng cho tin gửi sau khi đổi.')}>
          <Select value={String(settings.ttlPeriod)} searchable={false} aria-label={tr('Tự xoá tin nhắn')}
            onChange={(event) => change({ setting: 'autoDelete', seconds: Number(event.target.value) })}>
            {!TELEGRAM_TTL_OPTIONS.some((option) => option.value === settings.ttlPeriod) && (
              <option value={String(settings.ttlPeriod)}>{autoDeleteLabel(settings.ttlPeriod)}</option>
            )}
            {TELEGRAM_TTL_OPTIONS.map((option) => <option key={option.value} value={String(option.value)}>{option.label}</option>)}
          </Select>
        </FormField>
        <SaveFailed save={saves.autoDelete} onRetry={change} />
      </div>
    ),
  ].filter(Boolean);

  const pages = [
    access.reactions.show && (
      <ManageNavRow key="reactions" icon={<SmileIcon className="size-4" />} label={trc('trang quản lý nhóm', 'Cảm xúc')} value={reactionSummary(manage.reactions, channel)} onClick={() => onOpen('reactions')} />
    ),
    access.discussion.show && (
      <ManageNavRow key="discussion" icon={<MessageSquareIcon className="size-4" />} label={tr('Nhóm thảo luận')} value={settings.linkedChat ? linkedTitle || tr('Đang bật') : tr('Chưa có')} onClick={() => onOpen('discussion')} />
    ),
    access.adminLog.show && (
      <ManageNavRow key="log" icon={<HistoryIcon className="size-4" />} label={tr('Nhật ký quản trị')} onClick={() => onOpen('log')} />
    ),
  ].filter(Boolean);

  if (!rows.length && !pages.length) return null;
  return (
    <ManageSection className="space-y-4" title={tr('Cài đặt')} note={<SavedNote saves={saves} settings={SHOWN_HERE} />}>
      {rows}
      {!!pages.length && <div>{pages}</div>}
      {supergroup && facts.linked && (
        <ManageHint>{linkedTitle ? tr('Đây là nhóm thảo luận của kênh "{{title}}".', { title: linkedTitle }) : tr('Đây là nhóm thảo luận của một kênh.')}</ManageHint>
      )}
    </ManageSection>
  );
}

// ─── Upgrade, new owner, delete ───────────────────────────────────────────────

function DangerSection({ view, settings, access, onTransfer, onDeleted }: ManageSectionProps & { onTransfer: () => void; onDeleted: () => void }) {
  const { accountId, chatId, channel: account, api } = view;
  const channel = settings.peerType === 'channel';
  // The two-step password of the account belongs to Boss
  const employee = useEmployeeStore((state) => state.mode === 'employee');
  const [busy, setBusy] = useState(false);
  const transfer = access.transfer.show && !employee;
  if (!access.upgrade.show && !transfer && !access.delete.show) return null;

  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    try {
      await task();
    } catch (err: any) {
      notify(err?.message || tr('Không thực hiện được'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const upgrade = async () => {
    const ok = await showConfirm({
      title: tr('Nâng cấp lên siêu nhóm?'),
      message: tr('Siêu nhóm có link công khai, chủ đề, chế độ chậm và quyền riêng cho từng quản trị viên. Không đổi lại thành nhóm thường được.'),
      confirmText: tr('Nâng cấp'),
      variant: 'info',
    });
    if (!ok) return;
    await run(async () => {
      const { chatId: upgraded } = answered(await api.upgradeGroup!({ accountId, chatId }));
      notify(tr('Đã nâng cấp lên siêu nhóm'));
      if (upgraded) openConversation({ accountId, threadId: upgraded, threadType: 1, info: { display_name: settings.title, channel: account } });
    });
  };

  const remove = async () => {
    const ok = await showConfirm({
      title: channel ? tr('Xoá kênh "{{title}}" cho mọi người?', { title: settings.title }) : tr('Xoá nhóm "{{title}}" cho mọi người?', { title: settings.title }),
      message: tr('Toàn bộ tin nhắn trên Telegram bị xoá với tất cả mọi người. Không hoàn tác được.'),
      confirmText: channel ? tr('Xoá kênh') : tr('Xoá nhóm'),
    });
    if (!ok) return;
    await run(async () => {
      answered(await ipc.telegramUser!.deleteChat({ accountId, chatId }));
      notify(channel ? tr('Đã xoá kênh "{{title}}"', { title: settings.title }) : tr('Đã xoá nhóm "{{title}}"', { title: settings.title }));
      const chat = useChatStore.getState();
      chat.removeContact(accountId, chatId);
      if (chat.activeThreadId === chatId) chat.setActiveThread(null);
      onDeleted();
    });
  };

  return (
    <ManageSection>
      <div>
        {access.upgrade.show && <ManageNavRow icon={<UsersIcon className="size-4" />} label={tr('Nâng cấp lên siêu nhóm…')} disabled={busy} onClick={() => void upgrade()} />}
        {transfer && <ManageNavRow icon={<CrownIcon className="size-4" />} label={tr('Chuyển quyền sở hữu…')} disabled={busy} onClick={onTransfer} />}
        {access.delete.show && (
          <ManageNavRow icon={<TrashIcon className="size-4" />} tone="danger" disabled={busy} onClick={() => void remove()}
            label={channel ? tr('Xoá kênh cho mọi người…') : tr('Xoá nhóm cho mọi người…')} />
        )}
      </div>
    </ManageSection>
  );
}

// ─── Why something is not here ────────────────────────────────────────────────

function Limits({ view, settings }: ManageSectionProps) {
  const channel = settings.peerType === 'channel';
  const text = view.bot
    ? settings.isAdmin
      ? tr('Telegram không cho bot đổi các cài đặt khác (chế độ chậm, duyệt thành viên, cảm xúc…). Bạn đổi trong app Telegram.')
      : channel ? tr('Bot chưa là quản trị viên của kênh nên chưa đổi được gì. Bạn đặt bot làm quản trị viên trong app Telegram.')
        : tr('Bot chưa là quản trị viên của nhóm nên chưa đổi được gì. Bạn đặt bot làm quản trị viên trong app Telegram.')
    : !view.manage ? tr('Máy Boss đang chạy bản Deplao cũ nên mới có vài mục. Cập nhật Deplao trên máy Boss để thấy đủ cài đặt.')
      : settings.isAdmin ? ''
        : channel ? tr('Chỉ quản trị viên đổi được cài đặt của kênh.') : tr('Chỉ quản trị viên đổi được các cài đặt khác của nhóm.');
  return text ? <ManageSection><ManageHint>{text}</ManageHint></ManageSection> : null;
}
