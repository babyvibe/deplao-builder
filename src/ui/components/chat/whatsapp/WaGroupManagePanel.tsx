/**
 * "Quản lý nhóm" of a WhatsApp group, community or channel (GroupInfoPanel renders it instead of the Zalo / Telegram panels):
 * description, settings (only admins send, locked info, approval, who adds, disappearing timer), invite link, join requests,
 * members (promote / demote / remove) and communities (sub groups + announcement group). Channels: info + follow / unfollow.
 * Everything goes through waIpc. Members only see what they can change: the description and the disappearing timer when the
 * group info is not locked (WhatsApp refuses the rest), a locked description shows as plain text.
 *
 * Member names: a saved conversation name, then the name the main process found in Deplao's people table, then the group
 * member cache (event:groupInfoUpdate), then the phone number.
 */
import React from 'react';
import { tr } from '../../../../shared/i18n';
import { Button, Input, Select, Switch, Textarea } from '@/components/ui';
import { Spinner } from '@/components/common/PageLoading';
import PeerInitials from '@/components/common/avatars/PeerInitials';
import { showConfirm } from '../../common/ConfirmDialog';
import { useAppStore } from '@/store/app/appStore';
import { useChatStore } from '@/store/chat/chatStore';
import { waIpc, isWaFailure, type WaResult } from '@/lib/whatsapp/waIpc';
import { isPhoneOnlyName } from '@/lib/chat/links/linkRisk';
import { isWaNewsletter } from './waMessageView';
import { waTimerLabel } from './WaMessageBubble';

export interface Person { jid: string; lid?: string; phone?: string; isAdmin?: boolean; isSuperAdmin?: boolean; displayName?: string }
export interface GroupData {
  jid: string; name: string; topic?: string; isAnnounce?: boolean; isLocked?: boolean; ephemeralSec?: number;
  isParent?: boolean; parentJid?: string; isDefaultSubGroup?: boolean; isJoinApprovalRequired?: boolean;
  memberAddMode?: 'admin_add' | 'all_member_add'; participants?: Person[];
}

const userPart = (jid: string) => String(jid || '').split('@')[0].split(':')[0];
const notify = (message: string, type: 'success' | 'error' | 'info' = 'info') => useAppStore.getState().showNotification(message, type);

/** A real name, or '' for empty / phone-only text and for a cache entry that only repeats the id. */
function realName(name: unknown, id?: string): string {
  const text = String(name || '').trim();
  return text && text !== id && !isPhoneOnlyName(text) ? text : '';
}

/** id part (before @ and the device) -> first real name; ids of one person (LID, phone) all point at it. */
export function nameIndex(entries: Array<{ id: string; name: unknown }>): Map<string, string> {
  const map = new Map<string, string>();
  for (const { id, name } of entries) {
    const key = userPart(id);
    const real = realName(name, id);
    if (key && real && !map.has(key)) map.set(key, real);
  }
  return map;
}

/** Shown name of a member: saved conversation name > name from Deplao (main process) > group member cache > phone. */
export function waMemberName(p: Person, contactNames: Map<string, string>, memberNames: Map<string, string>): string {
  const keys = [userPart(p.jid), userPart(p.lid || ''), p.phone || ''].filter(Boolean);
  const pick = (map: Map<string, string>) => keys.map((k) => map.get(k)).find(Boolean) || '';
  return pick(contactNames) || realName(p.displayName) || pick(memberNames) || (p.phone ? `+${p.phone}` : userPart(p.jid));
}

/**
 * Description and settings. Admins get every control; a member gets the description and the disappearing timer only while
 * the group info is not locked, and a locked description as plain text (nothing at all when it is empty).
 */
export function WaGroupInfoSections({ group, topic, onTopic, isAdmin, busy, patch }: {
  group: GroupData;
  topic: string;
  onTopic: (value: string) => void;
  isAdmin: boolean;
  busy: string;
  patch: (key: string, fields: Record<string, unknown>, failure: string) => Promise<boolean>;
}) {
  const canEditInfo = isAdmin || !group.isLocked;
  const timer = String(group.ephemeralSec || 0);
  return (
    <>
      {canEditInfo ? (
        <Section title={tr('Mô tả')}>
          <Textarea value={topic} onChange={(e) => onTopic(e.target.value)} rows={3}
            placeholder={tr('Thêm mô tả cho nhóm')}
            className="min-w-0" />
          {topic !== String(group.topic || '') && (
            <div className="flex justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={() => onTopic(String(group.topic || ''))}>{tr('Huỷ')}</Button>
              <Button size="sm" disabled={busy === 'topic'} onClick={() => void patch('topic', { topic }, tr('Không lưu được mô tả'))}>
                {busy === 'topic' && <Spinner size={4} />}{tr('Lưu')}
              </Button>
            </div>
          )}
        </Section>
      ) : group.topic ? (
        <Section title={tr('Mô tả')}>
          <p className="whitespace-pre-wrap break-words text-sm text-foreground/90">{group.topic}</p>
        </Section>
      ) : null}

      {canEditInfo && (
        <Section title={tr('Cài đặt')}>
          {isAdmin && (
            <>
              <Row label={tr('Chỉ quản trị viên được nhắn')}>
                <Switch checked={!!group.isAnnounce} aria-label={tr('Chỉ quản trị viên được nhắn')}
                  onCheckedChange={(v: boolean) => void patch('announce', { announce: v }, tr('Không đổi được cài đặt'))} />
              </Row>
              <Row label={tr('Khoá cài đặt nhóm')} hint={tr('Chỉ quản trị viên được sửa tên, ảnh, mô tả')}>
                <Switch checked={!!group.isLocked} aria-label={tr('Khoá cài đặt nhóm')}
                  onCheckedChange={(v: boolean) => void patch('locked', { locked: v }, tr('Không đổi được cài đặt'))} />
              </Row>
              <Row label={tr('Duyệt thành viên mới')}>
                <Switch checked={!!group.isJoinApprovalRequired} aria-label={tr('Duyệt thành viên mới')}
                  onCheckedChange={(v: boolean) => void patch('joinApproval', { joinApproval: v }, tr('Không đổi được cài đặt'))} />
              </Row>
              <Row label={tr('Thành viên được thêm người')}>
                <Switch checked={group.memberAddMode === 'all_member_add'} aria-label={tr('Thành viên được thêm người')}
                  onCheckedChange={(v: boolean) => void patch('add', { memberAddMode: v ? 'all_member_add' : 'admin_add' }, tr('Không đổi được cài đặt'))} />
              </Row>
            </>
          )}
          <div>
            <p className="mb-2 text-sm text-foreground/90">{tr('Tin nhắn tự huỷ')}</p>
            <Select value={timer} onChange={(e) => void patch('timer', { ephemeralSec: Number(e.target.value) }, tr('Không đổi được hẹn giờ'))}>
              <option value="0">{tr('Tắt')}</option>
              <option value="86400">{waTimerLabel(86400)}</option>
              <option value="604800">{waTimerLabel(604800)}</option>
              <option value="7776000">{waTimerLabel(7776000)}</option>
            </Select>
          </div>
        </Section>
      )}
    </>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="min-w-0 flex-1">
        <span className="block text-sm text-foreground/90 leading-tight">{label}</span>
        {hint && <span className="block text-13 text-muted-foreground">{hint}</span>}
      </span>
      {children}
    </div>
  );
}

function Section({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <div className="border-t border-border px-4 py-3 space-y-3">
      {title && <p className="text-xs font-medium text-muted-foreground">{title}</p>}
      {children}
    </div>
  );
}

async function ask<T extends object>(promise: Promise<WaResult<T>>, failure: string): Promise<(T & { success: true }) | null> {
  try {
    const res = await promise;
    if (isWaFailure(res)) { notify(`${failure}: ${res.error}`, 'error'); return null; }
    return res as T & { success: true };
  } catch (e: any) {
    notify(`${failure}: ${e?.message || e}`, 'error');
    return null;
  }
}

function NewsletterPanel({ accountId, threadId }: { accountId: string; threadId: string }) {
  const [info, setInfo] = React.useState<any>(null);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    let live = true;
    void ask(waIpc.newsletterInfo({ accountId, threadId }), tr('Không tải được kênh')).then((res) => { if (live && res) setInfo(res.newsletter); });
    return () => { live = false; };
  }, [accountId, threadId]);
  const following = !!info && info.role && info.role !== 'guest';
  const toggle = async (follow: boolean) => {
    setBusy(true);
    const res = await ask(waIpc.newsletterFollow({ accountId, threadId, follow }), follow ? tr('Không theo dõi được') : tr('Không bỏ theo dõi được'));
    if (res) setInfo((prev: any) => ({ ...prev, role: follow ? 'subscriber' : 'guest' }));
    setBusy(false);
  };
  const setMute = async (mute: boolean) => {
    const res = await ask(waIpc.newsletterFollow({ accountId, threadId, mute }), tr('Không đổi được thông báo'));
    if (res) setInfo((prev: any) => ({ ...prev, muted: mute }));
  };
  if (!info) return <div className="flex justify-center py-6"><Spinner size={5} /></div>;
  return (
    <>
      <Section>
        <p className="text-sm font-semibold text-foreground break-words">{info.name}{info.verified ? ' ✓' : ''}</p>
        {info.description && <p className="whitespace-pre-wrap break-words text-13 text-muted-foreground">{info.description}</p>}
        {typeof info.subscribers === 'number' && <p className="text-13 text-muted-foreground">{tr('{{count}} người theo dõi', { count: info.subscribers })}</p>}
      </Section>
      <Section>
        <Button variant={following ? 'secondary' : 'primary'} className="w-full" disabled={busy} onClick={() => void toggle(!following)}>
          {busy && <Spinner size={4} />}{following ? tr('Bỏ theo dõi') : tr('Theo dõi')}
        </Button>
        {following && <Row label={tr('Tắt thông báo')}><Switch checked={!!info.muted} onCheckedChange={(v: boolean) => void setMute(v)} aria-label={tr('Tắt thông báo')} /></Row>}
      </Section>
    </>
  );
}

export default function WaGroupManagePanel({ accountId, groupId, onBack, asModal, isAdminHint }: {
  accountId: string;
  groupId: string;
  onBack: () => void;
  asModal?: boolean;
  isAdminHint?: boolean;
}) {
  const newsletter = isWaNewsletter(groupId);
  const [group, setGroup] = React.useState<GroupData | null>(null);
  const [loading, setLoading] = React.useState(!newsletter);
  const [topic, setTopic] = React.useState('');
  const [link, setLink] = React.useState('');
  const [requests, setRequests] = React.useState<Person[]>([]);
  const [subGroups, setSubGroups] = React.useState<GroupData[]>([]);
  const [busy, setBusy] = React.useState('');
  const cachedMembers = useAppStore((s) => s.groupInfoCache[accountId]?.[groupId]?.members);

  const load = React.useCallback(async () => {
    const res = await ask(waIpc.getGroupInfo({ accountId, threadId: groupId }), tr('Không tải được thông tin nhóm'));
    if (res?.group) { setGroup(res.group as GroupData); setTopic(String(res.group.topic || '')); }
    setLoading(false);
  }, [accountId, groupId]);
  React.useEffect(() => { if (!newsletter) void load(); }, [load, newsletter]);

  const myNumber = accountId.replace(/^wa_/, '');
  const me = group?.participants?.find((p) => p.phone === myNumber || userPart(p.jid) === myNumber);
  const isAdmin = me ? !!(me.isAdmin || me.isSuperAdmin) : !!isAdminHint;

  // Link, requests and sub groups load once the group is known
  React.useEffect(() => {
    if (!group || newsletter) return;
    if (isAdmin) {
      void ask(waIpc.groupInviteLink({ accountId, threadId: groupId }), tr('Không lấy được link nhóm')).then((r) => { if (r) setLink(r.link); });
      if (group.isJoinApprovalRequired) void ask(waIpc.groupRequests({ accountId, threadId: groupId, action: 'list' }), tr('Không tải được yêu cầu')).then((r) => { if (r) setRequests((r.requests || r.participants || []) as Person[]); });
    }
    if (group.isParent) void ask(waIpc.getCommunityGroups({ accountId, threadId: groupId }), tr('Không tải được nhóm con')).then((r) => { if (r) setSubGroups(r.groups as GroupData[]); });
  }, [group?.jid, group?.isParent, group?.isJoinApprovalRequired, isAdmin]); // eslint-disable-line react-hooks/exhaustive-deps

  const patch = async (key: string, fields: Record<string, unknown>, failure: string) => {
    setBusy(key);
    const res = await ask(waIpc.updateGroup({ accountId, threadId: groupId, ...fields }), failure);
    if (res) await load();
    setBusy('');
    return !!res;
  };

  const resetLink = async () => {
    const ok = await showConfirm({ title: tr('Đặt lại link nhóm?'), message: tr('Link cũ sẽ không còn dùng được.'), confirmText: tr('Đặt lại'), variant: 'danger' });
    if (!ok) return;
    const res = await ask(waIpc.groupInviteLink({ accountId, threadId: groupId, reset: true }), tr('Không đặt lại được link'));
    if (res) setLink(res.link);
  };

  const decide = async (people: Person[], action: 'approve' | 'reject') => {
    if (!people.length) return;
    setBusy('requests');
    const res = await ask(waIpc.groupRequests({ accountId, threadId: groupId, action, participants: people.map((p) => p.jid) }), tr('Không xử lý được yêu cầu'));
    if (res) { setRequests((prev) => prev.filter((p) => !people.some((x) => x.jid === p.jid))); void load(); }
    setBusy('');
  };

  const changeMember = async (person: Person, action: 'promote' | 'demote' | 'remove') => {
    if (action === 'remove') {
      const ok = await showConfirm({ title: tr('Xoá khỏi nhóm?'), message: person.displayName || person.phone || userPart(person.jid), confirmText: tr('Xoá'), variant: 'danger' });
      if (!ok) return;
    }
    setBusy(`m:${person.jid}`);
    const res = await ask(waIpc.updateGroupMembers({ accountId, threadId: groupId, action, participants: [person.jid] }), tr('Không đổi được thành viên'));
    if (res) await load();
    setBusy('');
  };

  // Rebuilt when the group (re)loads; the conversation list is read once per load, not followed live
  const contactNames = React.useMemo(
    () => nameIndex((useChatStore.getState().contacts[accountId] || []).map((c) => ({ id: c.contact_id, name: c.alias || c.display_name }))),
    [accountId, group], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const memberNames = React.useMemo(
    () => nameIndex((cachedMembers || []).map((m) => ({ id: m.userId, name: m.displayName }))),
    [cachedMembers],
  );
  const nameOf = (p: Person) => waMemberName(p, contactNames, memberNames);

  const shell = asModal ? 'flex flex-col w-full h-full overflow-y-auto' : 'w-72 h-full flex-shrink-0 bg-card border-l border-border flex flex-col overflow-y-auto';
  const header = (
    <div className="flex items-center gap-2 px-3 py-3 border-b border-border">
      <button onClick={onBack} aria-label={tr('Quay lại')} className="p-1 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground press-sm">
        <svg className="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="15 18 9 12 15 6" /></svg>
      </button>
      <span className="text-sm font-semibold text-foreground flex-1 text-center pr-6">{newsletter ? tr('Quản lý kênh') : group?.isParent ? tr('Quản lý cộng đồng') : tr('Quản lý nhóm')}</span>
    </div>
  );

  if (newsletter) return <div className={shell}>{header}<NewsletterPanel accountId={accountId} threadId={groupId} /></div>;
  if (loading || !group) return <div className={shell}>{header}<div className="flex justify-center py-6"><Spinner size={5} /></div></div>;

  const members = group.participants || [];
  const pendingLink = link && !link.startsWith('http') ? `https://chat.whatsapp.com/${link}` : link;

  return (
    <div className={shell}>
      {header}

      <WaGroupInfoSections group={group} topic={topic} onTopic={setTopic} isAdmin={isAdmin} busy={busy} patch={patch} />

      {isAdmin && (
        <Section title={tr('Link mời')}>
          <div className="flex items-center gap-2">
            <Input controlSize="sm" value={pendingLink} readOnly className="min-w-0 flex-1 truncate" />
            <Button size="sm" variant="secondary" disabled={!link} onClick={() => { void navigator.clipboard.writeText(pendingLink); notify(tr('Đã sao chép link'), 'success'); }}>{tr('Sao chép')}</Button>
          </div>
          <Button size="sm" variant="outline" className="w-full" onClick={() => void resetLink()}>{tr('Đặt lại link')}</Button>
        </Section>
      )}

      {isAdmin && group.isJoinApprovalRequired && (
        <Section title={tr('Yêu cầu vào nhóm ({{count}})', { count: requests.length })}>
          {requests.length === 0 && <p className="text-13 text-muted-foreground">{tr('Chưa có yêu cầu nào')}</p>}
          {requests.map((p) => (
            <div key={p.jid} className="flex items-center gap-2">
              <PeerInitials id={p.jid} name={nameOf(p)} className="size-8 text-xs" />
              <span className="min-w-0 flex-1 truncate text-sm">{nameOf(p)}</span>
              <Button size="sm" disabled={busy === 'requests'} onClick={() => void decide([p], 'approve')}>{tr('Duyệt')}</Button>
              <Button size="sm" variant="secondary" disabled={busy === 'requests'} onClick={() => void decide([p], 'reject')}>{tr('Từ chối')}</Button>
            </div>
          ))}
          {requests.length > 1 && (
            <div className="flex gap-2">
              <Button size="sm" className="flex-1" disabled={busy === 'requests'} onClick={() => void decide(requests, 'approve')}>{tr('Duyệt tất cả')}</Button>
              <Button size="sm" variant="secondary" className="flex-1" disabled={busy === 'requests'} onClick={() => void decide(requests, 'reject')}>{tr('Từ chối tất cả')}</Button>
            </div>
          )}
        </Section>
      )}

      {(group.isParent || group.parentJid) && (
        <Section title={tr('Cộng đồng')}>
          {group.parentJid && <p className="text-13 text-muted-foreground">{group.isDefaultSubGroup ? tr('Đây là nhóm thông báo của cộng đồng') : tr('Nhóm này thuộc một cộng đồng')}</p>}
          {group.isParent && subGroups.length === 0 && <p className="text-13 text-muted-foreground">{tr('Chưa có nhóm con')}</p>}
          {subGroups.map((g) => (
            <button key={g.jid} type="button" className="flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-muted"
              onClick={() => { useChatStore.getState().setActiveThread(g.jid, 1); }}>
              <PeerInitials id={g.jid} name={g.name} className="size-8 text-xs" />
              <span className="min-w-0 flex-1 truncate text-sm">{g.name}</span>
              {g.isDefaultSubGroup && <span className="shrink-0 rounded-full bg-primary/20 px-2 text-10">{tr('Thông báo')}</span>}
            </button>
          ))}
        </Section>
      )}

      <Section title={tr('Thành viên ({{count}})', { count: members.length })}>
        {members.map((p) => {
          const role = p.isSuperAdmin ? tr('Chủ nhóm') : p.isAdmin ? tr('Quản trị viên') : '';
          const mine = !!me && p.jid === me.jid;
          const pending = busy === `m:${p.jid}`;
          return (
            <div key={p.jid} className="flex items-center gap-2">
              <PeerInitials id={p.jid} name={nameOf(p)} className="size-8 text-xs" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{nameOf(p)}</span>
                {role && <span className="block text-11 text-muted-foreground">{role}</span>}
              </span>
              {isAdmin && !mine && !p.isSuperAdmin && (
                <>
                  <Button size="sm" variant="secondary" disabled={pending} onClick={() => void changeMember(p, p.isAdmin ? 'demote' : 'promote')}>{p.isAdmin ? tr('Gỡ quyền') : tr('Làm quản trị')}</Button>
                  <Button size="sm" variant="destructive" disabled={pending} onClick={() => void changeMember(p, 'remove')}>{tr('Xoá')}</Button>
                </>
              )}
            </div>
          );
        })}
      </Section>
    </div>
  );
}
