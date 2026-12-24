/**
 * What an admin does with one person of a Telegram group / channel without a form: the question, the call, the notification. Used by the
 * member list and by the pages of the management screen. Each answers true when the person's place in the group changed.
 */
import { showConfirm } from '@/components/common/ConfirmDialog';
import { useAppStore } from '@/store/app/appStore';
import { answered } from '@/hooks/telegram/usePagedList';
import type { TelegramManageView } from '@/hooks/telegram/useTelegramManage';
import { isTelegramChannelLike, type TelegramGroupPerson } from '../../../../../shared/telegram/groupManage';
import { tr, trc } from '../../../../../shared/i18n';
import { personName } from './manageUi';

export type ManagedPerson = Pick<TelegramGroupPerson, 'id' | 'name' | 'username'>;

export function notify(message: string, type: 'success' | 'error' | 'info' = 'success'): void {
  useAppStore.getState().showNotification(message, type);
}

/** Runs a call and tells how it went. */
async function attempt(call: () => Promise<unknown>, done: string): Promise<boolean> {
  try {
    await call();
    notify(done);
    return true;
  } catch (err: any) {
    notify(err?.message || tr('Không thực hiện được'), 'error');
    return false;
  }
}

/** `block`: the person cannot come back until an admin allows it; otherwise an invite link lets them in again. */
export async function removePerson(view: TelegramManageView, person: ManagedPerson, block: boolean): Promise<boolean> {
  const { accountId, chatId, api, settings } = view;
  const name = personName(person);
  const channel = settings?.peerType === 'channel';
  const ok = await showConfirm(block ? {
    title: channel ? tr('Chặn {{name}} khỏi kênh?', { name }) : tr('Chặn {{name}} khỏi nhóm?', { name }),
    message: view.bot
      ? tr('Người này bị xoá và không vào lại được, cho tới khi bạn bỏ chặn trong app Telegram.')
      : tr('Người này bị xoá và không vào lại được, cho tới khi bạn bỏ chặn ở mục "Người bị chặn" trong phần Quản lý.'),
    confirmText: tr('Chặn'),
  } : {
    title: channel ? tr('Xoá {{name}} khỏi kênh?', { name }) : tr('Xoá {{name}} khỏi nhóm?', { name }),
    message: settings && !isTelegramChannelLike(settings.peerType)
      ? tr('Người này vẫn vào lại được bằng link mời.')
      : tr('Người này vẫn vào lại được bằng link mời. Muốn không cho vào nữa thì chọn "Chặn".'),
    confirmText: trc('thành viên nhóm', 'Xoá'),
  });
  if (!ok) return false;
  try {
    const res = await api.deleteChatUser({ accountId, chatId, userId: person.id, allowReturn: !block });
    // Gone already: the list on screen was older than the group
    if (res?.code === 'NOT_PARTICIPANT') {
      notify(tr('{{name}} đã rời nhóm từ trước', { name }), 'info');
      return true;
    }
    answered(res);
    notify(block ? tr('Đã chặn {{name}}', { name }) : trc('thành viên nhóm', 'Đã xoá {{name}}', { name }));
    return true;
  } catch (err: any) {
    notify(err?.message || tr('Không thực hiện được'), 'error');
    return false;
  }
}

export async function demoteAdmin(view: TelegramManageView, person: ManagedPerson): Promise<boolean> {
  const { accountId, chatId, api } = view;
  const name = personName(person);
  const ok = await showConfirm({
    title: tr('Gỡ quyền quản trị của {{name}}?', { name }),
    message: view.settings?.peerType === 'channel' ? tr('Người này vẫn theo dõi kênh như mọi người.') : tr('Người này vẫn ở trong nhóm như thành viên thường.'),
    confirmText: trc('quản trị viên', 'Gỡ quyền'),
    variant: 'warning',
  });
  if (!ok) return false;
  return attempt(async () => answered(await api.setAdminRights({ accountId, chatId, userId: person.id, rights: null })),
    tr('Đã gỡ quyền quản trị của {{name}}', { name }));
}

/** A basic group has no separate rights: an admin gets all of them. */
export async function promoteInBasicGroup(view: TelegramManageView, person: ManagedPerson): Promise<boolean> {
  const { accountId, chatId, api } = view;
  const name = personName(person);
  const ok = await showConfirm({
    title: tr('Đặt {{name}} làm quản trị viên?', { name }),
    message: tr('Quản trị viên nhóm thường sửa được thông tin nhóm, thêm và xoá thành viên. Muốn chọn từng quyền thì nâng cấp lên siêu nhóm.'),
    confirmText: tr('Đặt làm quản trị viên'),
    variant: 'info',
  });
  if (!ok) return false;
  return attempt(async () => answered(await api.setAdminRights({ accountId, chatId, userId: person.id, rights: 'default' })),
    tr('{{name}} đã là quản trị viên', { name }));
}

export async function deletePersonMessages(view: TelegramManageView, person: ManagedPerson): Promise<boolean> {
  const { accountId, chatId, api } = view;
  if (!api.deleteMemberMessages) return false;
  const name = personName(person);
  const ok = await showConfirm({
    title: tr('Xoá mọi tin nhắn của {{name}}?', { name }),
    message: tr('Tin của người này trong nhóm sẽ biến mất với mọi thành viên. Không hoàn tác được. Deplao vẫn giữ bản lưu, có ghi là đã xoá.'),
    confirmText: tr('Xoá tin nhắn'),
  });
  if (!ok) return false;
  return attempt(async () => answered(await api.deleteMemberMessages!({ accountId, chatId, userId: person.id })),
    tr('Đã xoá tin nhắn của {{name}}', { name }));
}

export async function liftRestriction(view: TelegramManageView, person: ManagedPerson): Promise<boolean> {
  const { accountId, chatId, api } = view;
  const name = personName(person);
  return attempt(async () => answered(await api.restrictMember({ accountId, chatId, userId: person.id, permissions: null })),
    tr('{{name}} đã có lại quyền như mọi thành viên', { name }));
}

/** Lets a removed person come back; `addBack` puts them in the group right away. */
export async function allowBack(view: TelegramManageView, person: ManagedPerson, addBack: boolean): Promise<boolean> {
  const { accountId, chatId, api } = view;
  const name = personName(person);
  try {
    const res = answered(await api.unblockGroupMember({ accountId, chatId, userId: person.id, addBack }));
    if (addBack && !res.added) {
      notify(tr('{{name}} vào lại được bằng link mời, nhưng chưa thêm thẳng vào được: {{error}}', { name, error: res.addError || '' }), 'info');
    } else notify(addBack ? tr('Đã thêm lại {{name}}', { name }) : tr('{{name}} vào lại được bằng link mời', { name }));
    return true;
  } catch (err: any) {
    notify(err?.message || tr('Không thực hiện được'), 'error');
    return false;
  }
}
