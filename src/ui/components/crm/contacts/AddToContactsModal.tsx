import React, { useEffect, useState, useRef, useCallback } from 'react';
import DataAccessor, { isReadFailure } from '@/lib/data/DataAccessor';
import ipc, { buildZaloAuth } from '@/lib/ipc';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useAppStore, LabelData } from '@/store/app/appStore';
import { useEmployeeResync } from '@/hooks/accounts/useEmployeeResync';
import { readOutcome } from '@/lib/crm/loadFailure';
import ZaloLabelBadge from '../tags/ZaloLabelBadge';
import LoadFailedNotice from '../LoadFailedNotice';
import type { LocalLabelItem } from '@/components/common/inputs/LocalLabelSelector';
import { extractUserProfile } from '../../../../utils/zalo/profileUtils';
import { CloudIcon, CloseIcon, HardDriveIcon, SearchIcon } from '@/components/common/icons';
import { Button, Dialog, DialogTitle } from '@/components/ui';
import { CHANNEL } from '@/lib/channels/channelHelper';
import { waIpc } from '@/lib/whatsapp/waIpc';
import {
  WHATSAPP_CHECK_BATCH, displayCampaignPhone, isValidCampaignPhone, splitWhatsAppChecks, waPhoneDigits,
} from '../../../../shared/crm/campaignPhones';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { Textarea } from '@/components/ui';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface ContactToAdd {
  contactId: string;
  displayName: string;
  avatar: string;
  phone?: string;
}

type InputMode = 'list' | 'phones';
type TagTab = 'none' | 'local' | 'zalo';

interface AddToContactsModalProps {
  /** Contacts to add (from group members, etc.); if null, use the phone-number entry mode */
  contacts?: ContactToAdd[];
  /** Account override (if not passed, use activeAccountId) */
  zaloId?: string;
  onClose: () => void;
  /** Callback after adding is finished */
  onDone?: (addedCount: number) => void;
}

const SpinIcon = (
  <svg className="animate-spin" width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
    <path d="M21 12a9 9 0 1 1-6.219-8.56"/>
  </svg>
);

// ─── Main Component ───────────────────────────────────────────────────────────

export default function AddToContactsModal({ contacts, zaloId: overrideZaloId, onClose, onDone }: AddToContactsModalProps) {
  const activeAccountId = useAccountStore(s => s.activeAccountId);
  const getActiveAccount = useAccountStore(s => s.getActiveAccount);
  const isZaloAccount = useAccountStore(s => s.accounts.find(a => a.zalo_id === s.activeAccountId)?.channel === CHANNEL.ZALO);
  const isWhatsApp = useAccountStore(s => s.accounts.find(a => a.zalo_id === (overrideZaloId || s.activeAccountId))?.channel === 'whatsapp');
  const showNotification = useAppStore(s => s.showNotification);
  const allLabelsMap = useAppStore(s => s.labels);
  const accountId = overrideZaloId || activeAccountId || '';

  // ── Input mode state ─────────────────────────────────────────────────────
  const inputMode: InputMode = contacts && contacts.length > 0 ? 'list' : 'phones';
  const [phoneInput, setPhoneInput] = useState('');
  const [resolvedContacts, setResolvedContacts] = useState<ContactToAdd[]>([]);
  const [resolving, setResolving] = useState(false);
  // WhatsApp: numbers the lookup answered "no" for (shown, never added)
  const [notOnWhatsApp, setNotOnWhatsApp] = useState<string[]>([]);
  const [resolveProgress, setResolveProgress] = useState<{ current: number; total: number } | null>(null);
  const stopRef = useRef(false);

  // ── Tag options ──────────────────────────────────────────────────────────
  const [tagTab, setTagTab] = useState<TagTab>('none');
  const [selectedLocalLabelIds, setSelectedLocalLabelIds] = useState<number[]>([]);
  const [selectedZaloLabelIds, setSelectedZaloLabelIds] = useState<number[]>([]);

  // ── Labels data ──────────────────────────────────────────────────────────
  const [localLabels, setLocalLabels] = useState<LocalLabelItem[]>([]);
  const zaloLabels: LabelData[] = allLabelsMap[accountId] || [];
  // The last Local label load failed (employee: lost connection to BOSS): keep the labels on screen, show "Không tải được - Thử lại" (Failed to load - Retry)
  const [localLabelsFailed, setLocalLabelsFailed] = useState(false);
  const [localLabelsLoading, setLocalLabelsLoading] = useState(false);
  /** Account of the `localLabels` on screen: an error only keeps the old labels when they belong to this account. */
  const localLabelsOwnerRef = useRef<string | null>(null);
  const localLabelsSeqRef = useRef(0);

  // ── Processing state ─────────────────────────────────────────────────
  const [processing, setProcessing] = useState(false);
  const [processProgress, setProcessProgress] = useState<{ current: number; total: number } | null>(null);


  // ── Load local labels ────────────────────────────────────────────────────
  const loadLocalLabels = useCallback(async () => {
    if (!accountId) return;
    const owner = accountId;
    const seq = ++localLabelsSeqRef.current;
    setLocalLabelsLoading(true);
    let res: any;
    try {
      res = await DataAccessor.getLocalLabels({ zaloId: owner });
    } catch (err: any) {
      res = { success: false, error: err?.message };
    }
    if (seq !== localLabelsSeqRef.current) return; // a newer load has already finished
    setLocalLabelsLoading(false);
    const changedOwner = localLabelsOwnerRef.current !== null && localLabelsOwnerRef.current !== owner;
    if (isReadFailure(res)) {
      // Error → keep the labels of the exact account; labels of another account are dropped (including the selected ones)
      if (readOutcome(true, localLabelsOwnerRef.current, owner) === 'clear') {
        localLabelsOwnerRef.current = owner;
        setLocalLabels([]);
        if (changedOwner) setSelectedLocalLabelIds([]);
      }
      setLocalLabelsFailed(true);
      return;
    }
    if (res?.labels) {
      localLabelsOwnerRef.current = owner;
      setLocalLabels(res.labels);
      if (changedOwner) setSelectedLocalLabelIds([]);
    }
    setLocalLabelsFailed(false);
  }, [accountId]);

  useEffect(() => { loadLocalLabels(); }, [loadLocalLabels]);

  // Employee mode: BOSS connection restored → reload the Local labels
  useEmployeeResync(loadLocalLabels);

  // ── Contact list to process ──────────────────────────────────────────────
  const finalContacts = inputMode === 'list' ? (contacts || []) : resolvedContacts;

  // ── Parse phone numbers ──────────────────────────────────────────────────
  const parsePhones = useCallback((): string[] => {
    const lines = phoneInput.split(/[\n,;]+/).map(s => s.trim().replace(/\s+/g, ''));
    // WhatsApp: international digits with the country code, never rewritten to the Vietnamese local form
    if (isWhatsApp) return [...new Set(lines.map(waPhoneDigits).filter(s => isValidCampaignPhone(s, 'whatsapp')))];
    return lines.filter(s => /^(\+84|0)\d{8,10}$/.test(s));
  }, [phoneInput, isWhatsApp]);

  // ── WhatsApp: check the numbers on WhatsApp in batches (isOnWhatsApp), keep the ones that have an account ──
  const handleCheckWhatsApp = useCallback(async () => {
    const phones = parsePhones();
    if (phones.length === 0) {
      showNotification(tr('Không tìm thấy SĐT hợp lệ nào'), 'info');
      return;
    }
    setResolving(true);
    setResolveProgress({ current: 0, total: phones.length });
    stopRef.current = false;
    const found: ContactToAdd[] = [];
    const missing: string[] = [];
    let failure = '';
    for (let i = 0; i < phones.length && !stopRef.current; i += WHATSAPP_CHECK_BATCH) {
      const batch = phones.slice(i, i + WHATSAPP_CHECK_BATCH);
      let res: any;
      try { res = await waIpc.isOnWhatsApp({ accountId, phones: batch }); } catch (err: any) { res = { success: false, error: err?.message }; }
      if (!res?.success) { failure = res?.error || tr('Không kiểm tra được WhatsApp'); break; }
      const { onWhatsApp, missing: no } = splitWhatsAppChecks(batch, res.results || []);
      onWhatsApp.forEach((row, phone) => {
        const id = String(row.jid || row.lid || '');
        if (id) found.push({ contactId: id, displayName: row.verifiedName || displayCampaignPhone(phone, 'whatsapp'), avatar: '', phone });
      });
      missing.push(...no);
      setResolveProgress({ current: Math.min(i + WHATSAPP_CHECK_BATCH, phones.length), total: phones.length });
    }
    setResolvedContacts(found);
    setNotOnWhatsApp(missing);
    setResolving(false);
    setResolveProgress(null);
    if (failure) showNotification(failure, 'error');
    else if (found.length === 0) showNotification(tr('Không có số nào dùng WhatsApp'), 'info');
  }, [parsePhones, accountId, showNotification]);

  // ── Resolve phone numbers → user info via Zalo API ───────────────────────
  const handleResolvePhones = useCallback(async () => {
    if (isWhatsApp) { await handleCheckWhatsApp(); return; }
    const phones = parsePhones();
    if (phones.length === 0) {
      showNotification(tr('Không tìm thấy SĐT hợp lệ nào'), 'info');
      return;
    }
    const acc = getActiveAccount();
    if (!acc) return;
    const auth = buildZaloAuth(acc);

    setResolving(true);
    setResolveProgress({ current: 0, total: phones.length });
    stopRef.current = false;
    const results: ContactToAdd[] = [];

    for (let i = 0; i < phones.length; i++) {
      if (stopRef.current) break;
      setResolveProgress({ current: i + 1, total: phones.length });
      try {
        const res = await ipc.zalo?.findUser({ auth, phone: phones[i] });
        const user = res?.response;
        if (user?.uid) {
          // Try to get more info
          try {
            const infoRes = await ipc.zalo?.getUserInfo({ auth, userId: user.uid });
            const profile = infoRes?.response?.changed_profiles?.[user.uid];
            const extracted = profile ? extractUserProfile(profile) : null;
            results.push({
              contactId: user.uid,
              displayName: extracted?.displayName || profile?.displayName || user.display_name || user.zalo_name || user.uid,
              avatar: extracted?.avatar || profile?.avatar || user.avatar || '',
              phone: phones[i],
            });
            // Pre-save gender/birthday so they appear in CRM right away
            if (extracted && (extracted.gender !== null || extracted.birthday)) {
              DataAccessor.updateContactProfile({
                zaloId: accountId,
                contactId: user.uid,
                displayName: extracted.displayName,
                avatarUrl: extracted.avatar,
                phone: phones[i],
                gender: extracted.gender,
                birthday: extracted.birthday,
              }).catch(() => {});
            }
          } catch {
            results.push({
              contactId: user.uid,
              displayName: user.display_name || user.zalo_name || user.uid,
              avatar: user.avatar || '',
              phone: phones[i],
            });
          }
        }
        // Delay to avoid rate limiting
        if (i < phones.length - 1) {
          await new Promise(r => setTimeout(r, 500));
        }
      } catch {
        // Skip failed numbers
      }
    }

    setResolvedContacts(results);
    setResolving(false);
    setResolveProgress(null);
    if (results.length === 0) {
      showNotification(tr('Không tìm thấy người dùng nào từ danh sách SĐT'), 'info');
    }
  }, [parsePhones, getActiveAccount, showNotification, isWhatsApp, handleCheckWhatsApp]);

  // ── Remove a resolved contact ────────────────────────────────────────────
  const removeResolved = (contactId: string) => {
    setResolvedContacts(prev => prev.filter(c => c.contactId !== contactId));
  };

  // ── Add contacts to DB + assign tags ─────────────────────────────────────
  const handleSubmit = useCallback(async () => {
    if (finalContacts.length === 0 || !accountId) return;
    setProcessing(true);
    setProcessProgress({ current: 0, total: finalContacts.length });

    try {
      // 1. Save contacts to DB (updateContactProfile upserts)
      for (let i = 0; i < finalContacts.length; i++) {
        setProcessProgress({ current: i + 1, total: finalContacts.length });
        const c = finalContacts[i];
        await DataAccessor.updateContactProfile({
          zaloId: accountId,
          contactId: c.contactId,
          displayName: c.displayName || c.contactId,
          avatarUrl: c.avatar || '',
          phone: c.phone || '',
          contactType: 'user',
        });
      }

      // 2. Assign local labels if selected (bulk transaction)
      if (tagTab === 'local' && selectedLocalLabelIds.length > 0) {
        await DataAccessor.bulkAssignLocalLabelToThread({
          zaloId: accountId,
          labelIds: selectedLocalLabelIds,
          threadIds: finalContacts.map(c => c.contactId),
        });
        window.dispatchEvent(new CustomEvent('local-labels-changed', { detail: { zaloId: accountId } }));
      }

      // 3. Assign Zalo labels if selected — batch in chunks to avoid API limit
      if (tagTab === CHANNEL.ZALO && selectedZaloLabelIds.length > 0) {
        try {
          const acc = getActiveAccount();
          if (acc) {
            const auth = buildZaloAuth(acc, accountId);
            const BATCH_SIZE = 50;
            const contactIds = finalContacts.map(c => c.contactId);

            // Process in batches to avoid Zalo API limit
            for (let i = 0; i < contactIds.length; i += BATCH_SIZE) {
              const batch = contactIds.slice(i, i + BATCH_SIZE);

              // Fetch fresh labels each batch (version changes after each update)
              const freshRes = await ipc.zalo?.getLabels({ auth });
              const freshLabels: LabelData[] = freshRes?.response?.labelData || [];
              const version: number = freshRes?.response?.version || 0;

              if (freshLabels.length === 0) break;

              const updated = freshLabels.map(label => {
                if (!selectedZaloLabelIds.includes(label.id)) return label;
                const existing = new Set(label.conversations || []);
                batch.forEach(id => existing.add(id));
                return { ...label, conversations: [...existing] };
              });

              const res = await ipc.zalo?.updateLabels({ auth, labelData: updated, version });
              if (!res?.success) {
                console.warn(`[AddToContacts] Zalo label batch ${i / BATCH_SIZE + 1} failed:`, res?.error);
              }

              // Small delay between batches to avoid rate limiting
              if (i + BATCH_SIZE < contactIds.length) {
                await new Promise(r => setTimeout(r, 300));
              }
            }

            // Final sync: fetch and save latest labels
            const finalRes = await ipc.zalo?.getLabels({ auth });
            if (finalRes?.response?.labelData) {
              const { setLabels } = useAppStore.getState();
              setLabels(accountId, finalRes.response.labelData);
            }
          }
        } catch (err: any) {
          showNotification(tr('Cảnh báo: Gán nhãn Zalo thất bại - {{v1}}', { v1: (err?.message || '') }), 'error');
        }
      }

      // Note: Workflow events are emitted by backend (databaseIpc.ts and zaloIpc.ts) to avoid duplicates

      showNotification(tr('Đã thêm {{count}} liên hệ vào CRM', { count: finalContacts.length }), 'success');
      // Trigger contacts list refresh in CRMPage
      window.dispatchEvent(new CustomEvent('crm-contacts-changed', { detail: { zaloId: accountId } }));
      onDone?.(finalContacts.length);
      onClose();
    } catch (err: any) {
      showNotification(tr('Lỗi: {{v1}}', { v1: (err?.message || tr('Không rõ')) }), 'error');
    } finally {
      setProcessing(false);
      setProcessProgress(null);
    }
  }, [finalContacts, accountId, tagTab, selectedLocalLabelIds, selectedZaloLabelIds, zaloLabels, localLabels, getActiveAccount, showNotification, onClose, onDone]);

  const phoneCount = parsePhones().length;

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }} size="md"
      dirty={phoneCount > 0 || selectedLocalLabelIds.length > 0 || selectedZaloLabelIds.length > 0}
      className="max-h-[85vh] max-w-[32.5rem]">
        {/* ── Header ─────────────────────────────────────────────────────────── */}
        <div className="px-6 pt-5 pb-3 border-b border-border flex-shrink-0">
          <div className="flex items-center gap-3 mb-1">
            <div className="w-9 h-9 rounded-xl bg-green-500/15 border border-green-500/30 flex items-center justify-center flex-shrink-0">
              <svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="none" stroke="#4ade80" strokeWidth="2.5">
                <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/>
                <line x1="20" y1="8" x2="20" y2="14"/><line x1="23" y1="11" x2="17" y2="11"/>
              </svg>
            </div>
            <div className="min-w-0 flex-1">
              <DialogTitle className="font-semibold text-sm">{tr('Thêm vào Liên hệ CRM')}</DialogTitle>
              <p className="text-xs text-muted-foreground mt-0.5">
                {inputMode === 'list'
                  ? tr('{{count}} liên hệ đã chọn', { count: finalContacts.length })
                  : tr('Nhập danh sách SĐT để tra cứu & thêm vào liên hệ')}
              </p>
            </div>
          </div>
        </div>

        {/* ── Body ───────────────────────────────────────────────────────────── */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">

          {/* ── Phone input mode ───────────────────────────────────────────── */}
          {inputMode === 'phones' && resolvedContacts.length === 0 && (
            <div>
              {isWhatsApp
                ? <div className="text-muted-foreground text-xs">{tr('Nhập số có mã nước, ví dụ 84901234567. Số nào không dùng WhatsApp sẽ được báo và không thêm vào.')}</div>
                : <div className="text-red-400 text-xs">{tr('Zalo hạn chế bạn tìm kiếm SĐT theo ngày để tránh trục lợi từ tính năng tìm kiếm, nên nhập tối đa 30 số 1 giờ và không quá 100-200 số 1 ngày để hoạt động an toàn.')}</div>}
              <label className="text-xs text-muted-foreground mb-1.5 block mt-2">
                {trx('Nhập danh sách SĐT <0>(mỗi dòng 1 số, hoặc cách nhau bởi dấu phẩy)</0>', { 0: <span className="text-muted-foreground" /> })}
              </label>
              <Textarea
                value={phoneInput}
                onChange={e => setPhoneInput(e.target.value)}
                placeholder={isWhatsApp ? "84901234567\n+14155550123" : "0901234567\n0912345678\n+84987654321"}
                rows={6}
                disabled={resolving}
                className="w-full resize-none font-mono"
              />
              {phoneInput.trim() && (
                <p className="text-xs text-muted-foreground mt-1.5">
                  {trx('Phát hiện <0>{{phoneCount}}</0> SĐT hợp lệ', { 0: <span className="text-green-400 font-medium" />, phoneCount })}
                </p>
              )}

              {/* Resolve progress */}
              {resolveProgress && (
                <div className="mt-3">
                  <div className="flex items-center justify-between text-xs text-muted-foreground mb-1.5">
                    <span className="flex items-center gap-1.5">
                      {SpinIcon}
                      <span>{trx('Đang tra cứu: <0>{{current}}</0>/{{total}}', { 0: <span className="text-foreground font-medium" />, current: resolveProgress.current, total: resolveProgress.total })}</span>
                    </span>
                    <span className="text-green-400 font-medium">
                      {Math.round((resolveProgress.current / resolveProgress.total) * 100)}%
                    </span>
                  </div>
                  <div className="h-1.5 bg-muted rounded-full overflow-hidden">
                    <div className="h-full bg-green-500 rounded-full transition-[width] duration-200"
                      style={{ width: `${(resolveProgress.current / resolveProgress.total) * 100}%` }} />
                  </div>
                  <button onClick={() => { stopRef.current = true; }}
                    className="mt-2 text-xs text-red-400 hover:text-red-300 transition-colors">
                    {tr('Dừng tra cứu')}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* ── Resolved contacts preview ──────────────────────────────────── */}
          {inputMode === 'phones' && resolvedContacts.length > 0 && (
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs text-muted-foreground">
                  {trx('Tìm thấy <0>{{count}}</0> người dùng', { 0: <span className="text-green-400 font-medium" />, count: resolvedContacts.length })}
                </span>
                <button
                  onClick={() => { setResolvedContacts([]); setNotOnWhatsApp([]); }}
                  className="text-xs text-muted-foreground hover:text-foreground/80 transition-colors">
                  {tr('← Nhập lại')}
                </button>
              </div>
              <div className="max-h-48 overflow-y-auto border border-border rounded-xl divide-y divide-border/50">
                {resolvedContacts.map(c => (
                  <div key={c.contactId} className="flex items-center gap-2.5 px-3 py-2">
                    {c.avatar
                      ? <img src={c.avatar} alt="" className="w-8 h-8 rounded-full object-cover flex-shrink-0" />
                      : <div className="w-8 h-8 rounded-full bg-blue-600 flex items-center justify-center text-white text-xs font-bold flex-shrink-0">{(c.displayName || '?').charAt(0).toUpperCase()}</div>}
                    <div className="flex-1 min-w-0">
                      <p className="text-sm text-foreground truncate">{c.displayName}</p>
                      {c.phone && <p className="text-11 text-muted-foreground">{isWhatsApp ? displayCampaignPhone(c.phone, 'whatsapp') : c.phone}</p>}
                    </div>
                    <button onClick={() => removeResolved(c.contactId)}
                      className="text-muted-foreground hover:text-red-400 transition-colors flex-shrink-0 p-0.5">
                      <svg width="0.75rem" height="0.75rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                        <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                      </svg>
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* ── WhatsApp: numbers without a WhatsApp account (not added) ─────── */}
          {inputMode === 'phones' && isWhatsApp && notOnWhatsApp.length > 0 && (
            <div className="rounded-xl border border-red-500/30 bg-red-500/5 px-3 py-2">
              <p className="text-xs font-medium text-red-400">{trx('{{count}} số không dùng WhatsApp (không thêm)', { count: notOnWhatsApp.length })}</p>
              <p className="mt-1 max-h-24 overflow-y-auto break-all font-mono text-11 text-muted-foreground">
                {notOnWhatsApp.map(phone => displayCampaignPhone(phone, 'whatsapp')).join(', ')}
              </p>
            </div>
          )}

          {/* ── List mode: preview contacts ────────────────────────────────── */}
          {inputMode === 'list' && finalContacts.length > 0 && (
            <div>
              <span className="text-xs text-muted-foreground mb-1.5 block">{tr('Danh sách liên hệ')}</span>
              <div className="max-h-40 overflow-y-auto border border-border rounded-xl divide-y divide-border/50">
                {finalContacts.slice(0, 50).map(c => (
                  <div key={c.contactId} className="flex items-center gap-2.5 px-3 py-2">
                    {c.avatar
                      ? <img src={c.avatar} alt="" className="w-8 h-8 rounded-full object-cover flex-shrink-0" />
                      : <div className="w-8 h-8 rounded-full bg-blue-600 flex items-center justify-center text-white text-xs font-bold flex-shrink-0">{(c.displayName || '?').charAt(0).toUpperCase()}</div>}
                    <div className="flex-1 min-w-0">
                      <p className="text-sm text-foreground truncate">{c.displayName}</p>
                      {c.phone && <p className="text-11 text-muted-foreground">{c.phone}</p>}
                    </div>
                  </div>
                ))}
                {finalContacts.length > 50 && (
                  <p className="text-xs text-muted-foreground px-3 py-2 text-center">
                    {trx('... và {{v1}} liên hệ khác', { v1: finalContacts.length - 50 })}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* ── Tag assignment section ─────────────────────────────────────── */}
          {(inputMode === 'list' || resolvedContacts.length > 0) && (
            <div className="border border-border rounded-xl overflow-hidden">
              <div className="px-4 py-2.5 bg-muted border-b border-border">
                <p className="text-xs text-foreground/80 font-medium">{trx('Gắn nhãn <0>(tuỳ chọn)</0>', { 0: <span className="text-muted-foreground" /> })}</p>
              </div>

              {/* Tag mode tabs */}
              <div className="px-3 pt-3 pb-2">
                <div className="flex bg-muted/60 rounded-lg p-0.5 gap-0.5">
                  <button onClick={() => setTagTab('none')}
                    className={`flex-1 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${tagTab === 'none' ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground'} press`}>
                    {trx('<0/> Không gắn', { 0: <CloseIcon className="w-4 h-4 inline" /> })}
                  </button>
                  <button onClick={() => setTagTab('local')}
                    className={`flex-1 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${tagTab === 'local' ? 'bg-blue-600 text-white' : 'text-muted-foreground hover:text-foreground'} press`}>{trx('<0/> Nhãn Local', { 0: <HardDriveIcon className="w-4 h-4 inline" /> })}
                  </button>
                  {isZaloAccount && (
                    <button onClick={() => setTagTab('zalo')}
                      className={`flex-1 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${tagTab === CHANNEL.ZALO ? 'bg-blue-600 text-white' : 'text-muted-foreground hover:text-foreground'} press`}>
                      {trx('<0/> Nhãn Zalo', { 0: <CloudIcon className="w-4 h-4 inline" /> })}
                    </button>
                  )}
                </div>
              </div>

              {/* Local labels list */}
              {tagTab === 'local' && (
                <div className="px-3 pb-3 max-h-36 overflow-y-auto">
                  {localLabels.length === 0 && localLabelsFailed ? (
                    <LoadFailedNotice text={tr('Không tải được Nhãn Local')} onRetry={loadLocalLabels} busy={localLabelsLoading} />
                  ) : localLabels.length === 0 ? (
                    <p className="text-xs text-muted-foreground py-2 text-center">{tr('Chưa có Nhãn Local nào')}</p>
                  ) : (
                    <div className="space-y-1">
                      {localLabels.map(label => {
                        const isSelected = selectedLocalLabelIds.includes(label.id);
                        return (
                          <button key={label.id}
                            onClick={() => setSelectedLocalLabelIds(prev =>
                              isSelected ? prev.filter(x => x !== label.id) : [...prev, label.id]
                            )}
                            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-muted transition-colors text-left">
                            <span className={`w-4 h-4 rounded border flex-shrink-0 flex items-center justify-center text-xs ${
                              isSelected ? 'bg-blue-600 border-blue-600 text-white' : 'border-border-strong'
                            }`}>
                              {isSelected && '✓'}
                            </span>
                            <span className="w-3 h-3 rounded-full flex-shrink-0" style={{ backgroundColor: label.color || '#3b82f6' }} />
                            {label.emoji && <span className="text-xs">{label.emoji}</span>}
                            <span className="text-sm text-foreground truncate">{label.name}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Zalo labels list */}
              {tagTab === CHANNEL.ZALO && (
                <div className="px-3 pb-3 max-h-36 overflow-y-auto">
                  <p className="text-10 text-muted-foreground mb-1.5">{tr('Zalo chỉ cho phép 1 nhãn / hội thoại')}</p>
                  {zaloLabels.length === 0 ? (
                    <p className="text-xs text-muted-foreground py-2 text-center">{tr('Chưa có nhãn Zalo nào')}</p>
                  ) : (
                    <div className="space-y-1">
                      {zaloLabels.map(label => {
                        const isSelected = selectedZaloLabelIds.includes(label.id);
                        return (
                          <button key={label.id}
                            onClick={() => setSelectedZaloLabelIds(
                              isSelected ? [] : [label.id]
                            )}
                            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-muted transition-colors text-left">
                            <span className={`w-4 h-4 rounded-full border flex-shrink-0 flex items-center justify-center text-xs ${
                              isSelected ? 'bg-blue-600 border-blue-600 text-white' : 'border-border-strong'
                            }`}>
                              {isSelected && '●'}
                            </span>
                            <ZaloLabelBadge label={label} size="xs" />
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

            </div>
          )}

          {/* ── Processing progress ───────────────────────────────────────── */}
          {processProgress && (
            <div>
              <div className="flex items-center justify-between text-xs text-muted-foreground mb-1.5">
                <span className="flex items-center gap-1.5">
                  {SpinIcon}
                  <span>{trx('Đang thêm liên hệ: <0>{{current}}</0>/{{total}}', { 0: <span className="text-foreground font-medium" />, current: processProgress.current, total: processProgress.total })}</span>
                </span>
                <span className="text-green-400 font-medium">
                  {Math.round((processProgress.current / processProgress.total) * 100)}%
                </span>
              </div>
              <div className="h-1.5 bg-muted rounded-full overflow-hidden">
                <div className="h-full bg-green-500 rounded-full transition-[width] duration-200"
                  style={{ width: `${(processProgress.current / processProgress.total) * 100}%` }} />
              </div>
            </div>
          )}
        </div>

        {/* ── Footer ─────────────────────────────────────────────────────────── */}
        <div className="px-6 py-4 border-t border-border flex gap-2 flex-shrink-0">
          <Button variant="secondary" onClick={onClose} disabled={processing} className="flex-1">
            {tr('Hủy')}
          </Button>

          {/* Phone mode: "Tra cứu" (Look up) button */}
          {inputMode === 'phones' && resolvedContacts.length === 0 && (
            <Button
              onClick={handleResolvePhones}
              disabled={resolving || phoneCount === 0}
              className="flex-1 gap-1.5">
              {resolving ? <>{trx('{{SpinIcon}} Đang tra cứu...', { SpinIcon })}</> : <>{trx('<0/> Tra cứu {{v1}}', { 0: <SearchIcon className="w-4 h-4 inline" />, v1: phoneCount > 0 ? tr('{{v1}} SĐT', { v1: (phoneCount) }) : '' })}</>}
            </Button>
          )}

          {/* Submit button */}
          {(inputMode === 'list' || resolvedContacts.length > 0) && (
            <Button
              onClick={handleSubmit}
              disabled={processing || finalContacts.length === 0}
              className="flex-1 gap-1.5">
              {processing
                ? <>{trx('{{SpinIcon}} Đang xử lý...', { SpinIcon })}</>
                : <>
                    <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                      <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/>
                      <line x1="20" y1="8" x2="20" y2="14"/><line x1="23" y1="11" x2="17" y2="11"/>
                    </svg>
                    {trx('Thêm {{count}} liên hệ', { count: finalContacts.length })}
                  </>
              }
            </Button>
          )}
        </div>
    </Dialog>
  );
}
