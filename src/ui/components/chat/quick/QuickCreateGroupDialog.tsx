/**
 * Create a Telegram / Messenger / WhatsApp / Instagram group from a quick action (Zalo uses the existing CreateGroupModal).
 * Members are picked from the account's 1-1 conversations.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useChatStore } from '@/store/chat/chatStore';
import { useAppStore } from '@/store/app/appStore';
import type { AccountInfo } from '@/store/accounts/accountStore';
import ipc from '@/lib/ipc';
import { waIpc } from '@/lib/whatsapp/waIpc';
import { igIpc } from '@/lib/instagram/igIpc';
import DataAccessor from '@/lib/data/DataAccessor';
import { cn } from '@/lib/cn';
import { toLocalMediaUrl } from '@/lib/media/localMedia';
import {
  Button, Dialog, DialogBody, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input,
} from '@/components/ui';
import { CheckIcon, CloseIcon, SearchIcon } from '@/components/common/icons';
import { accountChannel, accountLabel, foldText, type OpenQuickConversation } from './quickActions';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';

const NO_CONTACTS: any[] = [];

interface MemberOption { id: string; name: string; avatar: string; sub: string; time: number }

function MemberAvatar({ src, name }: { src: string; name: string }) {
  const [failed, setFailed] = useState(false);
  return src && !failed ? (
    <img src={toLocalMediaUrl(src)} alt="" onError={() => setFailed(true)} className="h-8 w-8 shrink-0 rounded-full object-cover" />
  ) : (
    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-semibold text-foreground/80">
      {(name || '?').charAt(0).toUpperCase()}
    </span>
  );
}

export default function QuickCreateGroupDialog({ account, onClose, onOpenConversation }: {
  account: AccountInfo;
  onClose: () => void;
  onOpenConversation: OpenQuickConversation;
}) {
  const channel = accountChannel(account);
  const isFacebook = channel === 'facebook';
  const isWhatsApp = channel === 'whatsapp';
  const isInstagram = channel === 'instagram';
  // Messenger and Instagram: name is optional, at least 2 people; WhatsApp: name required, members optional
  const nameOptional = isFacebook || isInstagram;
  const minMembers = nameOptional ? 2 : 0;
  const storeContacts = useChatStore(s => s.contacts[account.zalo_id] || NO_CONTACTS);
  const [loadedContacts, setLoadedContacts] = useState<any[] | null>(null);
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');

  // The inbox only loads the conversations of the account being viewed → other accounts read from the DB.
  useEffect(() => {
    if (storeContacts.length > 0) return undefined;
    let cancelled = false;
    DataAccessor.getConversations(account.zalo_id, 500)
      .then((res: any) => { if (!cancelled) setLoadedContacts(Array.isArray(res?.items) ? res.items : []); })
      .catch(() => { if (!cancelled) setLoadedContacts([]); });
    return () => { cancelled = true; };
  }, [account.zalo_id, storeContacts.length]);

  const options = useMemo<MemberOption[]>(() => {
    const source: any[] = storeContacts.length > 0 ? storeContacts : (loadedContacts || []);
    return source
      .filter(c => c?.contact_id && c.contact_type !== 'group' && String(c.contact_id) !== account.zalo_id)
      .map(c => ({
        id: String(c.contact_id),
        name: c.alias || c.display_name || String(c.contact_id),
        avatar: c.avatar_url || '',
        // Show the phone number only: Telegram / Facebook ids do not help recognize the person (still searchable by id)
        sub: c.phone || '',
        time: Number(c.last_message_time || 0),
      }))
      .sort((a, b) => b.time - a.time);
  }, [storeContacts, loadedContacts, account.zalo_id]);

  const visible = useMemo(() => {
    const needle = foldText(query.trim());
    const list = needle ? options.filter(o => foldText(`${o.name} ${o.id} ${o.sub}`).includes(needle)) : options;
    return list.slice(0, 300);
  }, [options, query]);

  const byId = useMemo(() => new Map(options.map(o => [o.id, o])), [options]);
  const toggle = (id: string) => setSelected(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  const loading = storeContacts.length === 0 && loadedContacts === null;
  const nameMissing = !nameOptional && !name.trim();
  const tooFew = selected.length < minMembers;
  const canCreate = !creating && !nameMissing && !tooFew;

  const create = async () => {
    if (!canCreate) return;
    if (name.length > 128) { setError(tr('Tên nhóm tối đa 128 ký tự')); return; }
    setCreating(true);
    setError('');
    try {
      const title = name.trim();
      const res: any = isFacebook
        ? await ipc.fb?.createGroup({ accountId: account.zalo_id, participants: selected, name: title })
        : isWhatsApp
          ? await waIpc.createGroup({ accountId: account.zalo_id, name: title, participants: selected })
          : isInstagram
            ? await igIpc.createGroup({ accountId: account.zalo_id, userIds: selected, ...(title ? { name: title } : {}) })
            : await ipc.telegramUser?.createGroup({ accountId: account.zalo_id, title, userIds: selected });
      if (!res?.success) {
        setError(res?.error || tr('Không tạo được nhóm'));
        return;
      }
      const threadId = String((isFacebook || isWhatsApp || isInstagram ? res.threadId : res.chatId) || '');
      const notes: string[] = [tr('Đã tạo nhóm "{{v1}}"', { v1: title || tr('mới') })];
      if (!isFacebook && !isWhatsApp && !isInstagram && Number(res.missing) > 0) notes.push(tr('{{missing}} người không thêm được do cài đặt riêng tư', { missing: res.missing }));
      if (isFacebook && res.renameError) notes.push(tr('chưa đặt được tên — đổi tên trong thông tin nhóm'));
      useAppStore.getState().showNotification(notes.join(' · '), notes.length > 1 ? 'warning' : 'success');
      if (threadId) onOpenConversation(account.zalo_id, threadId, 1, { display_name: title, channel });
      onClose();
    } catch (err: any) {
      setError(err?.message || tr('Không tạo được nhóm'));
    } finally {
      setCreating(false);
    }
  };

  return (
    <Dialog open onOpenChange={next => { if (!next && !creating) onClose(); }} size="md">
      <DialogHeader>
        <div className="min-w-0">
          <DialogTitle>{isFacebook ? tr('Tạo nhóm Messenger') : isWhatsApp ? tr('Tạo nhóm WhatsApp') : isInstagram ? tr('Tạo nhóm Instagram') : tr('Tạo nhóm Telegram')}</DialogTitle>
          <DialogDescription>{trx('Bằng tài khoản {{v1}}', { v1: accountLabel(account) })}</DialogDescription>
        </div>
        <DialogClose />
      </DialogHeader>
      <DialogBody className="space-y-3">
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground" htmlFor="quick-group-name">
            {trx('Tên nhóm{{v1}}', { v1: nameOptional ? tr(' (không bắt buộc)') : '' })}
          </label>
          <Input id="quick-group-name" autoFocus value={name} limit={128} onChange={e => setName(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') void create(); }}
            placeholder={isFacebook ? tr('Nhóm Messenger mới') : isInstagram ? tr('Nhóm Instagram mới') : tr('Ví dụ: Khách hàng VIP')} />
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">{tr('Thành viên')}</span>
            <span className="text-11 text-subtle-foreground">
              {selected.length > 0 ? tr('Đã chọn {{count}}', { count: selected.length }) : nameOptional ? tr('Chọn ít nhất 2 người') : tr('Có thể để trống')}
            </span>
          </div>
          {selected.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {selected.map(id => {
                const option = byId.get(id);
                return (
                  <span key={id} className="inline-flex max-w-[12rem] items-center gap-1 rounded-full bg-primary/10 py-0.5 pl-2.5 pr-1 text-xs text-primary">
                    <span className="truncate">{option?.name || id}</span>
                    <button type="button" onClick={() => toggle(id)} aria-label={tr('Bỏ {{v1}}', { v1: option?.name || id })}
                      className="rounded-full p-0.5 hover:bg-primary/15 press-sm"><CloseIcon className="h-3 w-3" /></button>
                  </span>
                );
              })}
            </div>
          )}
          <Input controlSize="sm" value={query} onChange={e => setQuery(e.target.value)} leftIcon={<SearchIcon className="size-3.5" />}
            placeholder={tr('Tìm theo tên, số điện thoại…')} className="text-13" />
          <div className="max-h-64 overflow-y-auto rounded-lg border border-border">
            {loading ? (
              <p className="px-3 py-6 text-center text-xs text-muted-foreground">{tr('Đang tải danh sách…')}</p>
            ) : visible.length === 0 ? (
              <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                {options.length === 0 ? tr('Tài khoản chưa có hội thoại 1-1 nào') : tr('Không có ai khớp')}
              </p>
            ) : (
              <ul className="divide-y divide-border/50">
                {visible.map(option => {
                  const checked = selected.includes(option.id);
                  return (
                    <li key={option.id}>
                      <button type="button" onClick={() => toggle(option.id)} aria-pressed={checked}
                        className={cn('flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors', checked ? 'bg-selected' : 'hover:bg-muted/60')}>
                        <MemberAvatar src={option.avatar} name={option.name} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-13 text-foreground">{option.name}</span>
                          {option.sub && <span className="block truncate font-mono text-11 text-subtle-foreground">{option.sub}</span>}
                        </span>
                        <span className={cn(
                          'flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors',
                          checked ? 'border-primary bg-primary text-primary-foreground' : 'border-border-strong',
                        )}>
                          {checked && <CheckIcon className="h-3 w-3" />}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <p className="text-11 leading-4 text-subtle-foreground">
            {isFacebook
              ? tr('Nhóm Messenger cần từ 3 người trở lên (gồm bạn).')
              : isInstagram ? tr('Nhóm Instagram cần từ 3 người trở lên (gồm bạn).')
              : isWhatsApp ? tr('Có thể tạo nhóm trống rồi thêm người sau. Người chặn bạn sẽ bị bỏ qua.')
              : tr('Không chọn ai: tạo siêu nhóm trống để mời sau. Người chặn được thêm vào nhóm sẽ bị bỏ qua.')}
          </p>
        </div>
        {error && <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</p>}
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={creating}>{tr('Huỷ')}</Button>
        <Button onClick={() => void create()} loading={creating} disabled={!canCreate}>{tr('Tạo nhóm')}</Button>
      </DialogFooter>
    </Dialog>
  );
}
