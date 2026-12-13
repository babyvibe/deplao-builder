/**
 * Trung tâm Ship Nhanh → Chăm sóc tự động: ONE set of customer notices (six texts + master auto-send switch +
 * one "Tự gửi" switch per status) attached to one or more pages.
 * The set is stored flat in each page's settings on the Deplao server (`page.notifyCustomer`, a
 * Record<string, string>: group key = template, `_enabled` / `_auto:<group>` = '1' when on), so every shop machine
 * shares it. Pages whose normalised set is the same form a group and are selected together when the screen opens
 * (see @/lib/integrations/nhanhship/carePages). A selected page with another set is a conflict: saving asks once
 * (overwrite / skip). A page deselected from the opened group goes back to the default notices (`notifyCustomer` = {}).
 * Read only on an employee machine. Sending automatically is a later stage and is not part of this screen.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { useAppStore } from '@/store/app/appStore';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import { shipCall } from '@/lib/integrations/nhanhship/api';
import type { NhanhShipPage, NhanhShipState } from '../../../../../shared/integrations/nhanhship/types';
import {
  DEFAULT_SHIP_TEMPLATES,
  SHIP_NOTIFY_MASTER_KEY,
  SHIP_TEMPLATE_GROUPS,
  SHIP_TEMPLATE_VARS,
  SHIP_TEMPLATE_KEYWORDS,
  fillShipTemplate,
  shipNotifyGroupKey,
} from '../../../../../shared/integrations/nhanhship/templates';
import {
  careGroupMembers,
  carePageSignature,
  careSetOf,
  careSetSignature,
} from '@/lib/integrations/nhanhship/carePages';
import { tr } from '../../../../../shared/i18n';
import { SHIP_GROUP_LABELS } from '@/lib/integrations/nhanhship/statusDisplay';
import { formatVnd } from '@/lib/integrations/nhanhship/format';
import { showConfirm } from '@/components/common/ConfirmDialog';
import {
  Button, Card, CardContent, CardHeader, CardTitle, EmptyState, Switch, Textarea,
} from '@/components/ui';
import AccountMultiDropdown from '@/components/common/accounts/AccountMultiDropdown';
import { Notice } from '@/components/settings/settingsUi';
import { HeartIcon } from '@/components/common/icons';
import { pageDisplayName, pageNoticeName } from './display';
import { PageLabel, SectionToolbar, TONE_TEXT, ToneBadge } from './centerUi';
import { accountOf } from './display';

/** Title of the page picker card (the picker is labelled by it). */
const PAGES_TITLE_ID = 'ship-notify-pages-title';

export interface NotifyCustomerSettingsProps {
  state: NhanhShipState;
  /** Page whose notice group is selected when the tab is opened from the "Báo khách" button of a page row. */
  focusPageId?: string;
  /** Opens the settings tab from the empty state (no page attached yet); without it the button is hidden. */
  onOpenSettings?: () => void;
}

/** Sample values of the preview; no real customer data is used. */
function sampleVars(pageName: string): Record<string, string> {
  return {
    [SHIP_TEMPLATE_VARS.customerName]: 'Nguyễn An',
    [SHIP_TEMPLATE_VARS.orderCode]: 'NHS123456',
    [SHIP_TEMPLATE_VARS.carrierName]: 'Nhanh',
    [SHIP_TEMPLATE_VARS.carrierCode]: 'NHS',
    [SHIP_TEMPLATE_VARS.codAmount]: formatVnd(150000),
    [SHIP_TEMPLATE_VARS.shipFee]: formatVnd(25000),
    [SHIP_TEMPLATE_VARS.pageName]: pageName,
    [SHIP_TEMPLATE_VARS.productName]: tr('Áo thun'),
    [SHIP_TEMPLATE_VARS.reason]: tr('Khách chưa nhận được hàng'),
  };
}

export default function NotifyCustomerSettings({ state, focusPageId, onOpenSettings }: NotifyCustomerSettingsProps) {
  const accounts = useAccountStore(s => s.accounts);
  const showNotification = useAppStore(s => s.showNotification);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const textareaRefs = useRef<Record<string, HTMLTextAreaElement | null>>({});
  const appliedFocusRef = useRef<string | undefined>(undefined);

  const pages = state.pages;
  const isBoss = state.isBossMachine !== false;

  // The set the screen opened with: the anchor page's group and the pages that shared it.
  const [opened] = useState(() => {
    const anchor = (focusPageId && pages.find(item => item.pageId === focusPageId)) || pages[0] || null;
    const members = anchor ? careGroupMembers(pages, anchor.pageId) : [];
    return { members, set: anchor ? careSetOf(anchor) : null };
  });
  const [selectedIds, setSelectedIds] = useState<string[]>(opened.members);
  /** Pages that shared the set when the screen opened; deselecting one resets it to the default notices. */
  const [originalIds, setOriginalIds] = useState<string[]>(opened.members);
  const [draft, setDraft] = useState<Record<string, string>>(() => opened.set?.templates ?? {});
  const [masterOn, setMasterOn] = useState(opened.set?.master ?? false);
  const [autoGroups, setAutoGroups] = useState<Record<string, boolean>>(opened.set?.groups ?? {});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Status whose template is shown in the editor (master-detail). */
  const [activeGroup, setActiveGroup] = useState<string>(SHIP_TEMPLATE_GROUPS[0]);
  const initialisedRef = useRef(pages.length > 0);

  const pageById = useMemo(() => {
    const map = new Map<string, NhanhShipPage>();
    for (const page of pages) map.set(page.pageId, page);
    return map;
  }, [pages]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  // Pages detached on another machine drop out of the selection.
  useEffect(() => {
    setSelectedIds(prev => {
      const next = prev.filter(id => pages.some(page => page.pageId === id));
      return next.length === prev.length ? prev : next;
    });
    setOriginalIds(prev => {
      const next = prev.filter(id => pages.some(page => page.pageId === id));
      return next.length === prev.length ? prev : next;
    });
  }, [pages]);

  // The pages were empty at mount: select the first group once they arrive.
  useEffect(() => {
    if (initialisedRef.current || !pages.length) return;
    if (focusPageId && pages.some(page => page.pageId === focusPageId)) return;
    initialisedRef.current = true;
    const members = careGroupMembers(pages, pages[0].pageId);
    const set = careSetOf(pages[0]);
    setSelectedIds(members);
    setOriginalIds(members);
    setDraft(set.templates);
    setMasterOn(set.master);
    setAutoGroups(set.groups);
  }, [pages, focusPageId]);

  // The "Báo khách" button of a page row opens this tab on that page's group.
  useEffect(() => {
    if (!focusPageId) {
      appliedFocusRef.current = undefined;
      return;
    }
    if (appliedFocusRef.current === focusPageId) return;
    const anchor = pages.find(page => page.pageId === focusPageId);
    if (!anchor) return;
    appliedFocusRef.current = focusPageId;
    const members = careGroupMembers(pages, focusPageId);
    const set = careSetOf(anchor);
    setSelectedIds(members);
    setOriginalIds(members);
    setDraft(set.templates);
    setMasterOn(set.master);
    setAutoGroups(set.groups);
    setError(null);
    requestAnimationFrame(() => rootRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }, [focusPageId, pages]);

  const draftSignature = useMemo(
    () => careSetSignature({ templates: draft, master: masterOn, groups: autoGroups }),
    [draft, masterOn, autoGroups],
  );

  const originalSet = useMemo(() => new Set(originalIds), [originalIds]);

  // Pages newly ticked whose own set differs from what is being edited. The pages that shared the opened set are the
  // copies being edited (like a quick message's own accounts), so they never ask.
  const conflictIds = useMemo(
    () => selectedIds.filter(id => {
      if (originalSet.has(id)) return false;
      const page = pageById.get(id);
      return !!page && carePageSignature(page) !== draftSignature;
    }),
    [selectedIds, originalSet, pageById, draftSignature],
  );

  // Pages that shared the opened set but are no longer ticked: they go back to the defaults on save.
  const droppedIds = useMemo(
    () => originalIds.filter(id => !selectedSet.has(id) && pageById.has(id)),
    [originalIds, selectedSet, pageById],
  );

  const pageNameOf = (pageId: string): string => {
    const page = pageById.get(pageId);
    return page ? (pageDisplayName(accounts, page.accountId) || page.pageId) : pageId;
  };

  const pageNoticeNameOf = (pageId: string): string => {
    const page = pageById.get(pageId);
    return page ? pageNoticeName(accounts, page.accountId) : '';
  };

  const previews = useMemo(() => {
    const vars = sampleVars(pageNoticeNameOf(selectedIds[0] || pages[0]?.pageId || ''));
    const out: Record<string, string> = {};
    for (const group of SHIP_TEMPLATE_GROUPS) out[group] = fillShipTemplate(draft[group], vars);
    return out;
  }, [draft, selectedIds, pages, accounts]);

  // The picker lists accounts (keyed by zalo_id): a page is chosen through the account that owns it.
  const pageAccountKey = (page: NhanhShipPage): string | undefined => accountOf(accounts, page.accountId)?.zalo_id;

  const pickerAccounts = useMemo(() => {
    const out: typeof accounts = [];
    const seen = new Set<string>();
    for (const page of pages) {
      const account = accountOf(accounts, page.accountId);
      if (!account || seen.has(account.zalo_id)) continue;
      seen.add(account.zalo_id);
      out.push(account);
    }
    return out;
  }, [pages, accounts]);

  const selectedAccountIds = useMemo(() => {
    const ids = new Set<string>();
    for (const page of pages) {
      const key = selectedSet.has(page.pageId) ? pageAccountKey(page) : undefined;
      if (key) ids.add(key);
    }
    return [...ids];
  }, [pages, accounts, selectedSet]);

  // Pages of accounts the picker cannot show keep their state, so a save never drops them by accident.
  const setAccountsSelection = (keys: string[]) => {
    const picked = new Set(keys);
    setSelectedIds(pages.filter((page) => {
      const key = pageAccountKey(page);
      return key ? picked.has(key) : selectedSet.has(page.pageId);
    }).map((page) => page.pageId));
  };

  const setGroupText = (group: string, text: string) => {
    setDraft(prev => ({ ...prev, [group]: text }));
  };

  const setGroupAuto = (group: string, next: boolean) => {
    if (!isBoss) return;
    setAutoGroups(prev => ({ ...prev, [group]: next }));
  };

  const insertVar = (group: string, token: string) => {
    if (!isBoss) return;
    const node = textareaRefs.current[group];
    const current = draft[group] ?? '';
    const start = node?.selectionStart ?? current.length;
    const end = node?.selectionEnd ?? current.length;
    setGroupText(group, current.slice(0, start) + token + current.slice(end));
    requestAnimationFrame(() => {
      const next = textareaRefs.current[group];
      if (!next) return;
      const pos = start + token.length;
      next.focus();
      next.setSelectionRange(pos, pos);
    });
  };

  /**
   * The set as stored for one page: the template of a group equal to the default is dropped, switches are written
   * as '1' / removed, and every other key the page already had is kept.
   */
  const buildNotify = (page: NhanhShipPage): Record<string, string> => {
    const notify: Record<string, string> = { ...(page.notifyCustomer || {}) };
    for (const group of SHIP_TEMPLATE_GROUPS) {
      const text = (draft[group] ?? '').trim();
      if (!text || text === (DEFAULT_SHIP_TEMPLATES[group] ?? '')) delete notify[group];
      else notify[group] = text;
      const switchKey = shipNotifyGroupKey(group);
      if (autoGroups[group]) notify[switchKey] = '1';
      else delete notify[switchKey];
    }
    if (masterOn) notify[SHIP_NOTIFY_MASTER_KEY] = '1';
    else delete notify[SHIP_NOTIFY_MASTER_KEY];
    return notify;
  };

  const save = async () => {
    if (saving || !isBoss) return;
    const selectedPages = pages.filter(page => selectedSet.has(page.pageId));
    if (!selectedPages.length) return;
    setError(null);

    if (droppedIds.length) {
      const ok = await showConfirm({
        title: tr('Bỏ chọn page sẽ gỡ bộ tin?'),
        message: tr('{{names}} sẽ về mẫu báo khách mặc định khi lưu.', { names: droppedIds.map(pageNameOf).join(', ') }),
        confirmText: tr('Tiếp tục lưu'),
        cancelText: tr('Hủy'),
        variant: 'warning',
      });
      if (!ok) return;
    }

    // Pages with another set: ask once, skip them when the shop chooses "Bỏ qua".
    const skipped = new Set<string>();
    if (conflictIds.length) {
      const overwrite = await showConfirm({
        title: tr('Ghi đè bộ tin cho page khác?'),
        message: tr('{{names}} đang dùng bộ tin khác. Ghi đè bằng bộ tin đang sửa?', { names: conflictIds.map(pageNameOf).join(', ') }),
        confirmText: tr('Ghi đè'),
        cancelText: tr('Bỏ qua'),
        variant: 'warning',
      });
      if (!overwrite) for (const id of conflictIds) skipped.add(id);
    }

    setSaving(true);
    const savedIds: string[] = [];
    const resetIds: string[] = [];
    let firstError: string | null = null;
    try {
      // One page at a time: the server keeps the page settings, so never fire these in parallel.
      for (const page of selectedPages) {
        if (skipped.has(page.pageId)) continue;
        const res = await shipCall('updatePage', { pageId: page.pageId, notifyCustomer: buildNotify(page) });
        if ('error' in res) firstError = firstError || res.error.message;
        else savedIds.push(page.pageId);
      }
      for (const pageId of droppedIds) {
        const res = await shipCall('updatePage', { pageId, notifyCustomer: {} });
        if ('error' in res) firstError = firstError || res.error.message;
        else resetIds.push(pageId);
      }
    } catch {
      firstError = firstError || tr('Không lưu được mẫu báo khách, thử lại sau');
    } finally {
      setSaving(false);
    }

    const doneCount = savedIds.length + resetIds.length;
    if (firstError) {
      setError(firstError);
      if (doneCount) {
        showNotification(tr('Đã lưu {{count}} page, còn page lỗi chưa lưu', { count: doneCount }), 'warning');
        await useNhanhShipStore.getState().refresh();
      }
      return;
    }
    if (!doneCount) {
      showNotification(tr('Không có page nào được lưu'), 'warning');
      return;
    }
    showNotification(
      skipped.size
        ? tr('Đã lưu {{count}} page, bỏ qua {{skipped}} page', { count: doneCount, skipped: skipped.size })
        : tr('Đã lưu mẫu báo khách cho {{count}} page', { count: doneCount }),
      'success',
    );
    // Only the pages that really received the set join the group: a page skipped as a conflict (or one that
    // failed) stays a conflict on the next save and is never reset when it is later unticked.
    setOriginalIds(savedIds);
    await useNhanhShipStore.getState().refresh();
  };

  const groupLabel = (group: string): string => SHIP_GROUP_LABELS[group] ?? group;
  const activeText = draft[activeGroup] ?? '';

  const toolbarActions = isBoss && pages.length > 0 ? (
    <>
      <Switch
        checked={masterOn}
        onCheckedChange={setMasterOn}
        label={tr('Tự gửi khi đổi trạng thái')}
        title={tr('Bật để tự gửi tin báo khách khi đơn đổi trạng thái. Tắt thì chỉ gửi tay bằng nút Gửi cho khách.')}
      />
      <Button size="sm" onClick={save} loading={saving} disabled={saving || selectedIds.length === 0}>
        {saving ? tr('Đang lưu...') : tr('Lưu mẫu')}
      </Button>
    </>
  ) : null;

  return (
    <div ref={rootRef} className="space-y-4">
      <SectionToolbar
        className="mb-0"
        title={tr('Tin báo khách')}
        description={tr('Mẫu tin gửi khách theo trạng thái đơn')}
        actions={toolbarActions}
      />

      {error && <Notice tone="destructive">{error}</Notice>}
      {!isBoss && <Notice tone="info">{tr('Chỉ máy chủ shop sửa mẫu báo khách.')}</Notice>}

      {!pages.length ? (
        <Card>
          <EmptyState
            icon={<HeartIcon className="h-6 w-6" />}
            title={tr('Chưa có page nào dùng Ship Nhanh')}
            description={tr('Gắn page trong Cài đặt để soạn tin báo khách')}
            action={onOpenSettings ? (
              <Button size="sm" onClick={onOpenSettings}>{tr('Gắn page')}</Button>
            ) : undefined}
          />
        </Card>
      ) : (
        <>
          {/* One set of notices, attached to the ticked pages. Title and picker share one line; the picker drops
              below the title when the window is narrow. */}
          <Card>
            <CardContent className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <CardTitle id={PAGES_TITLE_ID}>{tr('Áp dụng cho page')}</CardTitle>
                {isBoss ? (
                  <div role="group" aria-labelledby={PAGES_TITLE_ID} className="w-full min-w-0 sm:w-[24rem]">
                    <AccountMultiDropdown
                      accounts={pickerAccounts}
                      selectedIds={selectedAccountIds}
                      onChange={setAccountsSelection}
                      fullWidth
                      placeholder={tr('Chọn page')}
                      allLabel={tr('Tất cả page')}
                      selectAllLabel={tr('Chọn tất cả')}
                    />
                  </div>
                ) : (
                  <div role="group" aria-labelledby={PAGES_TITLE_ID} className="flex min-w-0 flex-wrap gap-1.5 sm:justify-end">
                    {pages.filter((page) => selectedSet.has(page.pageId)).map((page) => (
                      <span key={page.pageId} className="max-w-[16rem] rounded-full bg-muted px-2.5 py-1">
                        <PageLabel accountId={page.accountId} />
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {droppedIds.length > 0 && (
                <p className={cn('text-xs', TONE_TEXT.warning)}>
                  {tr('Bỏ chọn {{count}} page: khi lưu, các page này về mẫu mặc định.', { count: droppedIds.length })}
                </p>
              )}
              {conflictIds.length > 0 && (
                <p className={cn('text-xs', TONE_TEXT.neutral)}>
                  {tr('{{count}} page đang dùng bộ tin khác: khi lưu sẽ hỏi Ghi đè hoặc Bỏ qua.', { count: conflictIds.length })}
                </p>
              )}
              {isBoss && selectedIds.length === 0 && (
                <p className={cn('text-xs', TONE_TEXT.danger)}>{tr('Chọn ít nhất 1 page để lưu.')}</p>
              )}
            </CardContent>
          </Card>

          {!masterOn && (
            <Notice tone="info">{tr('Đang tắt tự gửi: tin chỉ gửi khi bấm Gửi cho khách trên thẻ đơn.')}</Notice>
          )}

          <Card>
            <CardHeader>
              <CardTitle>{tr('Mẫu tin theo trạng thái')}</CardTitle>
            </CardHeader>
            <CardContent padding="none" className="mt-4 grid border-t border-border md:grid-cols-[13rem_minmax(0,1fr)]">
              {/* Status list (master). */}
              <nav className="space-y-0.5 border-b border-border p-2 md:border-b-0 md:border-r">
                {SHIP_TEMPLATE_GROUPS.map(group => {
                  const selected = group === activeGroup;
                  return (
                    <button
                      key={group}
                      type="button"
                      onClick={() => setActiveGroup(group)}
                      aria-current={selected ? 'true' : undefined}
                      className={cn(
                        'flex h-9 w-full items-center gap-2 rounded-lg px-3 text-left text-[0.8125rem] transition-colors',
                        selected ? 'bg-primary/10 font-medium text-primary' : 'text-foreground hover:bg-muted',
                      )}
                    >
                      <span className="min-w-0 flex-1 truncate">{groupLabel(group)}</span>
                      {masterOn && autoGroups[group] ? <ToneBadge tone="success">{tr('Tự gửi')}</ToneBadge> : null}
                    </button>
                  );
                })}
              </nav>

              {/* Template editor of the selected status (detail). */}
              <div className="min-w-0 space-y-3 p-4">
                <div className="flex flex-wrap items-center gap-3">
                  <label htmlFor={`ship-notify-${activeGroup}`} className="text-sm font-semibold text-foreground">
                    {groupLabel(activeGroup)}
                  </label>
                  <Switch
                    size="sm"
                    checked={!!autoGroups[activeGroup]}
                    disabled={!isBoss || !masterOn}
                    onCheckedChange={next => setGroupAuto(activeGroup, next)}
                    label={tr('Tự gửi')}
                    title={tr('Tự gửi cho trạng thái này')}
                  />
                  {isBoss && (
                    <Button
                      variant="link"
                      size="sm"
                      className="ml-auto"
                      onClick={() => setGroupText(activeGroup, DEFAULT_SHIP_TEMPLATES[activeGroup] ?? '')}
                    >
                      {tr('Dùng mẫu mặc định')}
                    </Button>
                  )}
                </div>

                <Textarea
                  key={activeGroup}
                  id={`ship-notify-${activeGroup}`}
                  ref={(node) => { textareaRefs.current[activeGroup] = node; }}
                  rows={5}
                  value={activeText}
                  readOnly={!isBoss}
                  onChange={e => setGroupText(activeGroup, e.target.value)}
                  className={cn('leading-relaxed', !isBoss && 'cursor-default opacity-80')}
                />

                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-muted-foreground">{tr('Chèn từ khoá')}</p>
                  <div className="flex flex-wrap gap-1">
                    {SHIP_TEMPLATE_KEYWORDS.map(token => (
                      isBoss ? (
                        <button
                          key={token}
                          type="button"
                          onClick={() => insertVar(activeGroup, token)}
                          className="inline-flex h-6 items-center rounded-md border border-border bg-muted px-2 text-xs text-foreground transition-colors hover:bg-accent press"
                        >
                          {token}
                        </button>
                      ) : (
                        <span
                          key={token}
                          className="inline-flex h-6 items-center rounded-md border border-border bg-muted px-2 text-xs text-muted-foreground"
                        >
                          {token}
                        </span>
                      )
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-muted-foreground">{tr('Xem trước')}</p>
                  <p className="max-w-md whitespace-pre-line rounded-[1rem] rounded-bl-md bg-muted px-3 py-2 text-[0.8125rem] text-foreground">
                    {previews[activeGroup] || tr('Chưa có mẫu cho trạng thái này.')}
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
