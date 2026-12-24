/**
 * API keys: create (scope preset, account, IP, custom limits, ERP role, expiry), view, revoke.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import ipc, { ApiKeyCreateInput, ApiKeyRecord, ApiScopeInfo, ApiScopePreset } from '@/lib/ipc';
import { useAppStore } from '@/store/app/appStore';
import { useAccountStore } from '@/store/accounts/accountStore';
import { showConfirm } from '@/components/common/ConfirmDialog';
import { Spinner } from '@/components/common/PageLoading';
import { KeyIcon, PlusIcon } from '@/components/common/icons';
import type { AccountInfo } from '@/store/accounts/accountStore';
import { AccountPicker, Badge, btn, ErrorBox, Field, fmtAgo, fmtTime, OneTimeSecret, Section } from './apiUi';
import { tr, trc } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { Button, Checkbox, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, DialogTitle, Input, NumberInput, Select, Textarea } from '@/components/ui';

const ERP_ROLES: Array<{ id: ApiKeyRecord['erp_role']; label: string }> = [
  { id: 'member', label: tr('Thành viên') },
  { id: 'manager', label: trc('vai trò ERP', 'Quản lý') },
  { id: 'admin', label: tr('Quản trị') },
  { id: 'owner', label: tr('Chủ') },
  { id: 'guest', label: tr('Khách') },
];

const EXPIRY_OPTIONS = [
  { days: 0, label: tr('Không hết hạn') },
  { days: 30, label: tr('30 ngày') },
  { days: 90, label: tr('90 ngày') },
  { days: 365, label: tr('1 năm') },
];

export function useAccountOptions(): AccountInfo[] {
  return useAccountStore(s => s.accounts);
}

export function parseIpList(text: string): string[] {
  return text.split(/[\s,;]+/).map(x => x.trim()).filter(Boolean);
}

export function keyState(k: ApiKeyRecord, now = Date.now()): { label: string; tone: 'green' | 'red' | 'yellow' } {
  if (k.revoked_at) return { label: tr('Đã thu hồi'), tone: 'red' };
  if (k.expires_at && k.expires_at <= now) return { label: tr('Hết hạn'), tone: 'yellow' };
  return { label: tr('Hoạt động'), tone: 'green' };
}

interface Props {
  scopes: ApiScopeInfo[];
  presets: Record<string, ApiScopePreset>;
}

export default function ApiKeysPanel({ scopes, presets }: Props) {
  const showNotification = useAppStore(s => s.showNotification);
  const accounts = useAccountOptions();
  const [keys, setKeys] = useState<ApiKeyRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [includeRevoked, setIncludeRevoked] = useState(false);
  const [creating, setCreating] = useState(false);
  // Bumped on every open so the form starts empty each time.
  const [formRound, setFormRound] = useState(0);
  const [created, setCreated] = useState<{ name: string; key: string } | null>(null);
  const [usage, setUsage] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const res = await ipc.api!.listKeys(includeRevoked);
      if (res.success) {
        setKeys(res.keys || []);
        setError(null);
      } else {
        setError(res.error || tr('Không tải được danh sách key'));
      }
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setLoading(false);
    }
  }, [includeRevoked]);

  useEffect(() => { load(); }, [load]);

  const revoke = async (k: ApiKeyRecord) => {
    const ok = await showConfirm({
      title: tr('Thu hồi key "{{name}}"?', { name: k.name }),
      message: tr('Hệ thống đang dùng key này sẽ bị từ chối ngay. Webhook của key ngừng gửi. Không thể hoàn tác.'),
      confirmText: tr('Thu hồi'),
      variant: 'danger',
    });
    if (!ok) return;
    const res = await ipc.api!.revokeKey(k.id);
    showNotification(res.success ? tr('Đã thu hồi key') : res.error || tr('Thu hồi thất bại'), res.success ? 'success' : 'error');
    load();
  };

  const purge = async (k: ApiKeyRecord) => {
    const ok = await showConfirm({
      title: tr('Xoá hẳn key "{{name}}"?', { name: k.name }),
      message: tr('Xoá khỏi danh sách cùng các webhook của key. Nhật ký request vẫn giữ theo số ngày đã đặt.'),
      confirmText: tr('Xoá'),
      variant: 'danger',
    });
    if (!ok) return;
    const res = await ipc.api!.purgeKey(k.id);
    if (!res.success) showNotification(res.error || tr('Xoá thất bại'), 'error');
    load();
  };

  const loadUsage = async (k: ApiKeyRecord) => {
    const res = await ipc.api!.keyUsage(k.id, 24);
    if (res.success && res.usage) {
      const u = res.usage;
      setUsage(prev => ({ ...prev, [k.id]: tr('24 giờ: {{total}} request, {{errors}} lỗi', { total: u.total, errors: u.errors }) }));
    }
  };

  return (
    <div className="space-y-4">
      {created && (
        <OneTimeSecret title={tr('API key "{{name}}"', { name: created.name })} value={created.key} onDone={() => setCreated(null)} />
      )}

      <KeyForm
        key={formRound}
        open={creating}
        scopes={scopes}
        presets={presets}
        accounts={accounts}
        onCancel={() => setCreating(false)}
        onCreated={(name, key) => {
          setCreating(false);
          setCreated({ name, key });
          load();
        }}
      />

      <div className="flex items-center justify-between">
        <Checkbox checked={includeRevoked} onCheckedChange={setIncludeRevoked} label={tr('Hiện key đã thu hồi')} />
        <Button leftIcon={<PlusIcon className="size-3.5" />} onClick={() => { setFormRound(n => n + 1); setCreating(true); }}>
          {tr('Tạo API key…')}
        </Button>
      </div>

      <ErrorBox message={error} />
      {loading ? (
        <div className="flex justify-center py-8"><Spinner /></div>
      ) : (
        <KeysTable keys={keys} accounts={accounts} usage={usage} onRevoke={revoke} onPurge={purge} onUsage={loadUsage} />
      )}
    </div>
  );
}

export function KeysTable({ keys, accounts, usage, onRevoke, onPurge, onUsage }: {
  keys: ApiKeyRecord[];
  accounts: AccountInfo[];
  usage: Record<string, string>;
  onRevoke: (k: ApiKeyRecord) => void;
  onPurge: (k: ApiKeyRecord) => void;
  onUsage: (k: ApiKeyRecord) => void;
}) {
  if (keys.length === 0) {
    return (
      <Section title={tr('Chưa có API key')} icon={<KeyIcon className="w-4 h-4" />}>
        <p className="text-xs text-muted-foreground leading-relaxed">
          {tr('Tạo key cho từng hệ thống sẽ gọi vào Deplao (website, n8n, worker, chatbot). Key chỉ hiện một lần lúc tạo.')}
        </p>
      </Section>
    );
  }
  const accountName = (id: string) => accounts.find(a => a.zalo_id === id)?.full_name || id;
  return (
    <div className="space-y-2">
      {keys.map(k => {
        const st = keyState(k);
        const active = st.tone === 'green';
        return (
          <div key={k.id} className="bg-card rounded-xl p-3 space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-foreground truncate">{k.name}</p>
                <p className="text-11 text-subtle-foreground font-mono">{k.key_prefix}…</p>
              </div>
              <div className="flex items-center gap-1.5 flex-shrink-0">
                <Badge tone={st.tone}>{st.label}</Badge>
                {k.rate_limit_per_min > 0 && <Badge tone="blue">{trx('{{rate_limit_per_min}}/phút', { rate_limit_per_min: k.rate_limit_per_min })}</Badge>}
              </div>
            </div>
            <div className="flex flex-wrap gap-1" title={k.scopes.join('\n')}>
              {k.scopes.slice(0, 8).map(s => <Badge key={s}>{s}</Badge>)}
              {k.scopes.length > 8 && <Badge>+{k.scopes.length - 8}</Badge>}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-0.5 text-11 text-muted-foreground">
              <p>{trx('Tài khoản: {{v1}}', { v1: k.account_ids === null ? tr('tất cả') : k.account_ids.map(accountName).join(', ') || tr('không có') })}</p>
              <p>{trx('IP được phép: {{v1}}', { v1: k.allowed_ips && k.allowed_ips.length ? k.allowed_ips.join(', ') : tr('mọi IP') })}</p>
              <p>{trx('Dùng lần cuối: {{v1}}{{v2}}', { v1: fmtAgo(k.last_used_at), v2: k.last_used_ip ? ` · ${k.last_used_ip}` : '' })}</p>
              <p>{trx('Tạo lúc: {{v1}}{{v2}}', { v1: fmtTime(k.created_at), v2: k.expires_at ? tr(' · hết hạn {{v1}}', { v1: fmtTime(k.expires_at) }) : '' })}</p>
              {k.note && <p className="md:col-span-2">{trx('Ghi chú: {{note}}', { note: k.note })}</p>}
              {usage[k.id] && <p className="md:col-span-2 text-primary">{usage[k.id]}</p>}
            </div>
            <div className="flex gap-3 justify-end">
              <button type="button" className={btn.link} onClick={() => onUsage(k)}>{tr('Thống kê 24h')}</button>
              {active && <button type="button" className="text-xs text-destructive hover:text-destructive/80" onClick={() => onRevoke(k)}>{tr('Thu hồi')}</button>}
              {!active && <button type="button" className="text-xs text-destructive hover:text-destructive/80" onClick={() => onPurge(k)}>{tr('Xoá hẳn')}</button>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function KeyForm({ open, scopes, presets, accounts, onCancel, onCreated }: {
  open: boolean;
  scopes: ApiScopeInfo[];
  presets: Record<string, ApiScopePreset>;
  accounts: AccountInfo[];
  onCancel: () => void;
  onCreated: (name: string, key: string) => void;
}) {
  const showNotification = useAppStore(s => s.showNotification);
  const [name, setName] = useState('');
  const [selected, setSelected] = useState<Set<string>>(() => new Set(presets.chatbot?.scopes || []));
  const [accountIds, setAccountIds] = useState<string[] | null>(null);
  const [ips, setIps] = useState('');
  const [rate, setRate] = useState('0');
  const [erpRole, setErpRole] = useState<ApiKeyRecord['erp_role']>('member');
  const [expiryDays, setExpiryDays] = useState(0);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const groups = useMemo(() => {
    const map = new Map<string, ApiScopeInfo[]>();
    for (const sc of scopes) {
      const list = map.get(sc.group) || [];
      list.push(sc);
      map.set(sc.group, list);
    }
    return Array.from(map.entries());
  }, [scopes]);

  const toggleScope = (id: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const submit = async () => {
    if (!name.trim()) { setError(tr('Đặt tên cho key (vd: Website, n8n, Chatbot).')); return; }
    if (selected.size === 0) { setError(tr('Chọn ít nhất một quyền.')); return; }
    if (name.length > 100) { setError(tr('Tên tối đa {{max}} ký tự.', { max: 100 })); return; }
    if (note.length > 500) { setError(tr('Ghi chú tối đa {{max}} ký tự.', { max: 500 })); return; }
    if (accountIds !== null && accountIds.length === 0) { setError(tr('Chọn ít nhất một tài khoản hoặc để "Tất cả tài khoản".')); return; }
    const input: ApiKeyCreateInput = {
      name: name.trim(),
      scopes: Array.from(selected),
      accountIds,
      allowedIps: parseIpList(ips),
      rateLimitPerMin: Math.max(0, Math.floor(Number(rate) || 0)),
      erpRole,
      note: note.trim(),
      expiresAt: expiryDays ? Date.now() + expiryDays * 86_400_000 : null,
    };
    setSaving(true);
    setError(null);
    try {
      const res = await ipc.api!.createKey(input);
      if (res.success && res.key) {
        showNotification(tr('Đã tạo API key'), 'success');
        onCreated(input.name, res.key);
      } else {
        setError(res.error || tr('Tạo key thất bại'));
      }
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={o => { if (!o) onCancel(); }} size="lg" dirty={name !== '' || ips !== '' || note !== ''}>
      <DialogHeader>
        <DialogTitle>{tr('Tạo API key')}</DialogTitle>
        <DialogClose />
      </DialogHeader>
      <DialogBody className="space-y-4">
        <Field label={tr('Tên')}>
          <Input value={name} limit={100} placeholder={tr('Website bán hàng')} onChange={e => setName(e.target.value)} />
        </Field>

        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-foreground/80">{tr('Quyền')}</span>
            {Object.entries(presets).map(([id, p]) => (
              <button key={id} type="button" className={`press ${btn.secondary}`} onClick={() => setSelected(new Set(p.scopes))}>{p.label}</button>
            ))}
            <button type="button" className={btn.link} onClick={() => setSelected(new Set())}>{tr('Bỏ chọn hết')}</button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 max-h-72 overflow-y-auto pr-1">
            {groups.map(([group, list]) => (
              <div key={group} className="bg-muted rounded-lg px-3 py-2 space-y-1">
                <p className="text-11 font-semibold text-muted-foreground uppercase tracking-wide">{group}</p>
                {list.map(sc => (
                  <Checkbox
                    key={sc.id}
                    checked={selected.has(sc.id)}
                    onCheckedChange={() => toggleScope(sc.id)}
                    label={<>{sc.label} <span className="text-10 text-subtle-foreground font-mono">{sc.id}</span></>}
                  />
                ))}
              </div>
            ))}
          </div>
          {selected.has('admin') && (
            <p className="text-11 text-warning">{tr('Quyền "admin" bao gồm mọi quyền khác, kể cả quản lý nhân viên và cài đặt. Chỉ cấp cho hệ thống bạn hoàn toàn tin tưởng.')}</p>
          )}
        </div>

        <Field label={tr('Tài khoản được dùng')}>
          <AccountPicker accounts={accounts} value={accountIds} onChange={setAccountIds} />
        </Field>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label={tr('IP được phép')} hint={tr('Mỗi dòng một IP hoặc dải CIDR (vd 203.0.113.5, 10.0.0.0/8). Để trống = mọi IP.')}>
            <Textarea rows={3} className="font-mono" value={ips} onChange={e => setIps(e.target.value)} />
          </Field>
          <div className="space-y-3">
            <Field label={tr('Giới hạn request/phút')} hint={tr('0 = không giới hạn (mặc định). Bạn tự đặt nếu muốn chặn hệ thống gọi quá dày.')}>
              <NumberInput value={rate} onChange={setRate} />
            </Field>
            <Field label={tr('Vai trò ERP')} hint={tr('Quyền khi key gọi API công việc, dự án, chấm công…')}>
              <Select value={erpRole} onChange={e => setErpRole(e.target.value as ApiKeyRecord['erp_role'])}>
                {ERP_ROLES.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}
              </Select>
            </Field>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label={trc('ô chọn hạn dùng của kết nối', 'Hết hạn')}>
            <Select value={expiryDays} onChange={e => setExpiryDays(Number(e.target.value))}>
              {EXPIRY_OPTIONS.map(o => <option key={o.days} value={o.days}>{o.label}</option>)}
            </Select>
          </Field>
          <Field label={tr('Ghi chú')}>
            <Input value={note} limit={500} placeholder={tr('Ai dùng, để làm gì')} onChange={e => setNote(e.target.value)} />
          </Field>
        </div>

        <ErrorBox message={error} />
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" onClick={onCancel} disabled={saving}>{tr('Huỷ')}</Button>
        <Button loading={saving} onClick={submit}>{tr('Tạo key')}</Button>
      </DialogFooter>
    </Dialog>
  );
}
