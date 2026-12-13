/**
 * Trung tâm Ship Nhanh → Khiếu nại: the list (filtered by order, answers shown) and the create form.
 * A reason always comes from TICKET_REASONS; reason 6 needs the content. At most 5 images, 20 MB each, read to base64
 * in this renderer (no File.path). Looking at the answered tickets marks them as seen on this machine
 * (nhanhShipStore.unseenTicketAnswers drives the top-bar badge).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAppStore } from '@/store/app/appStore';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import { shipCall, type ShipCallError } from '@/lib/integrations/nhanhship/api';
import { formatShipDate } from '@/lib/integrations/nhanhship/format';
import {
  MAX_TICKET_IMAGES, MAX_TICKET_IMAGE_BYTES, TICKET_REASONS,
} from '../../../../../shared/integrations/nhanhship/constants';
import type { ShipOrderView, ShipTicket } from '../../../../../shared/integrations/nhanhship/types';
import { tr } from '../../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { Button, Card, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, DialogTitle, EmptyState, FormField, Select, Textarea } from '@/components/ui';
import { Notice } from '@/components/settings/settingsUi';
import { ImageIcon, MessageSquareIcon, PlusIcon } from '@/components/common/icons';
import type { ShipCenterSectionProps } from './centerTypes';
import { CenterLoading, SectionToolbar, ToneBadge } from './centerUi';


/** reason 6 ("Lý do khác") is the only one the Nhanh API requires content for. */
const CONTENT_REQUIRED_REASON = 6;
const MAX_CONTENT = 2000;

interface TicketImage {
  name: string;
  mime: string;
  dataBase64: string;
}

interface OrdersResult {
  items: ShipOrderView[];
}

/** Read one picked file to base64; FileReader only, File.path is not available in the renderer. */
function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export default function TicketsSection({ ctx }: ShipCenterSectionProps) {
  const showNotification = useAppStore((s) => s.showNotification);
  const unseen = useNhanhShipStore((s) => s.unseenTicketAnswers);
  const clearTicketAnswers = useNhanhShipStore((s) => s.clearTicketAnswers);

  // ── List ────────────────────────────────────────────────────────────────────
  const [tickets, setTickets] = useState<ShipTicket[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [orderFilter, setOrderFilter] = useState(ctx.orderCode || '');
  const [sentOrders, setSentOrders] = useState<ShipOrderView[]>([]);
  const [reloadTick, setReloadTick] = useState(0);

  // ── Create ──────────────────────────────────────────────────────────────────
  const [formOpen, setFormOpen] = useState(false);
  const [formOrderCode, setFormOrderCode] = useState(ctx.orderCode || '');
  const [reason, setReason] = useState('');
  const [content, setContent] = useState('');
  const [images, setImages] = useState<TicketImage[]>([]);
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState('');
  const [imageError, setImageError] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Opened for one order (the "Khiếu nại" button in a detail): filter it and stand ready to file.
  useEffect(() => {
    if (!ctx.orderCode) return;
    setOrderFilter(ctx.orderCode);
    setFormOrderCode(ctx.orderCode);
    setFormOpen(true);
  }, [ctx.orderCode]);

  useEffect(() => {
    let cancelled = false;
    void shipCall<OrdersResult>('listOrders', { limit: 200, pageId: ctx.pageId || undefined }).then((res) => {
      if (cancelled || !res.ok) return;
      const list = Array.isArray(res.data?.items) ? res.data.items : [];
      setSentOrders(list.filter((order) => !!order.orderCode
        && order.statusGroup !== 'draft'
        && order.statusGroup !== 'creating'
        && order.statusGroup !== 'deleted'));
    });
    return () => { cancelled = true; };
  }, [ctx.pageId]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setListError('');
    void shipCall<{ items: ShipTicket[] }>('listTickets', orderFilter ? { orderCode: orderFilter } : {}).then((res) => {
      if (cancelled) return;
      if (!res.ok) {
        setListError((res as { ok: false; error: ShipCallError }).error.message);
        setTickets([]);
        setLoading(false);
        return;
      }
      setTickets(Array.isArray(res.data?.items) ? res.data.items : []);
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [orderFilter, reloadTick]);

  // Opening the answered tickets counts as reading them on this machine.
  useEffect(() => {
    if (!unseen.length || !tickets.length) return;
    const keys = new Set(unseen);
    const anyVisible = tickets.some((ticket) => !!ticket.answer
      && (keys.has(String(ticket.id)) || keys.has(String(ticket.orderCode))));
    if (anyVisible) clearTicketAnswers();
  }, [unseen, tickets, clearTicketAnswers]);

  /** Sent orders of the list plus the one the center was opened for, so a filter is never hidden. */
  const orderChoices = useMemo(() => {
    const map = new Map<string, string>();
    for (const order of sentOrders) {
      if (order.orderCode) map.set(order.orderCode, order.local?.customerName || order.orderCode);
    }
    if (ctx.orderCode && !map.has(ctx.orderCode)) map.set(ctx.orderCode, ctx.orderCode);
    if (formOrderCode && !map.has(formOrderCode)) map.set(formOrderCode, formOrderCode);
    return [...map.entries()];
  }, [sentOrders, ctx.orderCode, formOrderCode]);

  const pickImages = useCallback(async (files: FileList | null) => {
    setImageError('');
    const picked = Array.from(files || []);
    if (!picked.length) return;
    const room = MAX_TICKET_IMAGES - images.length;
    if (picked.length > room) {
      setImageError(tr('Tối đa 5 ảnh'));
      return;
    }
    const next: TicketImage[] = [];
    for (const file of picked) {
      if (file.size > MAX_TICKET_IMAGE_BYTES) {
        setImageError(tr('Ảnh quá 20 MB'));
        continue;
      }
      try {
        next.push({
          name: file.name,
          mime: file.type || 'image/jpeg',
          dataBase64: await readFileBase64(file),
        });
      } catch {
        setImageError(tr('Không đọc được ảnh, thử ảnh khác'));
      }
    }
    if (next.length) setImages((current) => [...current, ...next]);
  }, [images.length]);

  const submit = async () => {
    if (creating) return;
    setFormError('');
    if (!formOrderCode) {
      setFormError(tr('Chọn đơn đã gửi hãng để khiếu nại'));
      return;
    }
    const reasonValue = Number(reason);
    if (!reasonValue) {
      setFormError(tr('Chọn lý do khiếu nại'));
      return;
    }
    const text = content.trim();
    if (reasonValue === CONTENT_REQUIRED_REASON && !text) {
      setFormError(tr('Lý do khác cần ghi nội dung'));
      return;
    }
    if (text.length > MAX_CONTENT) {
      setFormError(tr('Nội dung tối đa 2.000 ký tự'));
      return;
    }
    setCreating(true);
    try {
      const res = await shipCall<{ ticket: ShipTicket }>('createTicket', {
        orderCode: formOrderCode,
        reason: reasonValue,
        content: text || undefined,
        images,
      });
      if (!res.ok) {
        setFormError((res as { ok: false; error: ShipCallError }).error.message);
        return;
      }
      showNotification(tr('Đã gửi khiếu nại cho đơn {{code}}', { code: formOrderCode }), 'success');
      setFormOpen(false);
      setReason('');
      setContent('');
      setImages([]);
      setReloadTick((tick) => tick + 1);
    } finally {
      setCreating(false);
    }
  };

  const orderOptions = orderChoices.map(([code, label]) => (
    <option key={code} value={code}>{label === code ? code : `${code} · ${label}`}</option>
  ));

  return (
    <div>
      <SectionToolbar
        title={tr('Khiếu nại với hãng')}
        description={tr('Ship Nhanh chuyển khiếu nại cho hãng, câu trả lời hiện ở đây')}
        actions={(
          <>
            <Select
              controlSize="sm"
              wrapperClassName="w-60"
              aria-label={tr('Lọc theo đơn')}
              value={orderFilter}
              onChange={(event) => setOrderFilter(event.target.value)}
            >
              <option value="">{tr('Mọi đơn')}</option>
              {orderOptions}
            </Select>
            <Button
              size="sm"
              leftIcon={<PlusIcon className="h-4 w-4" />}
              onClick={() => { setFormOpen(true); setFormError(''); }}
            >
              {tr('Tạo khiếu nại…')}
            </Button>
          </>
        )}
      />

      <Dialog
        open={formOpen}
        onOpenChange={(open) => { setFormOpen(open); setFormError(''); }}
        size="lg"
        dirty={!!(reason || content.trim() || images.length)}
      >
        <DialogHeader>
          <div className="min-w-0">
            <DialogTitle>{tr('Tạo khiếu nại')}</DialogTitle>
          </div>
          <DialogClose />
        </DialogHeader>
        <DialogBody>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField label={tr('Đơn đã gửi hãng')}>
              <Select value={formOrderCode} onChange={(event) => setFormOrderCode(event.target.value)}>
                <option value="">{tr('Chọn đơn')}</option>
                {orderOptions}
              </Select>
            </FormField>
            <FormField label={tr('Lý do')}>
              <Select value={reason} onChange={(event) => setReason(event.target.value)}>
                <option value="">{tr('Chọn lý do')}</option>
                {TICKET_REASONS.map((item) => (
                  <option key={item.value} value={item.value}>{item.label}</option>
                ))}
              </Select>
            </FormField>
          </div>
          <FormField
            label={Number(reason) === CONTENT_REQUIRED_REASON ? tr('Nội dung (bắt buộc)') : tr('Nội dung')}
          >
            <Textarea
              value={content}
              limit={MAX_CONTENT}
              onChange={(event) => setContent(event.target.value)}
              placeholder={tr('Ghi rõ việc cần hãng xử lý')}
            />
          </FormField>
          <FormField label={tr('Ảnh (tối đa 5, mỗi ảnh tối đa 20 MB)')}>
            <div className="flex flex-wrap items-center gap-3">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/gif,image/webp"
                multiple
                className="hidden"
                disabled={images.length >= MAX_TICKET_IMAGES}
                onChange={(event) => {
                  void pickImages(event.target.files);
                  event.target.value = '';
                }}
              />
              <Button
                variant="outline"
                size="sm"
                leftIcon={<ImageIcon className="h-4 w-4" />}
                disabled={images.length >= MAX_TICKET_IMAGES}
                onClick={() => fileInputRef.current?.click()}
              >
                {tr('Chọn ảnh')}
              </Button>
              <span className="text-xs text-muted-foreground">
                {tr('{{count}}/5 ảnh', { count: images.length })}
              </span>
            </div>
            {images.length > 0 ? (
              <ul className="mt-1.5 space-y-1">
                {images.map((image, index) => (
                  <li key={`${image.name}:${index}`} className="flex items-center gap-2 rounded-lg bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
                    <span className="min-w-0 flex-1 truncate">{image.name}</span>
                    <button
                      type="button"
                      onClick={() => setImages((current) => current.filter((_, i) => i !== index))}
                      className="text-destructive hover:underline"
                    >
                      {tr('Bỏ')}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            {imageError && <p className="mt-1 text-xs text-destructive">{imageError}</p>}
          </FormField>
        </DialogBody>
        <DialogFooter>
          {formError && <p className="mr-auto text-xs text-destructive">{formError}</p>}
          <Button variant="secondary" onClick={() => { setFormOpen(false); setFormError(''); }}>
            {tr('Huỷ')}
          </Button>
          <Button onClick={() => void submit()} loading={creating} disabled={creating}>
            {creating ? tr('Đang gửi...') : tr('Gửi khiếu nại')}
          </Button>
        </DialogFooter>
      </Dialog>

      {loading ? (
        <CenterLoading text={tr('Đang tải khiếu nại...')} />
      ) : listError ? (
        <Notice tone="destructive">{listError}</Notice>
      ) : tickets.length === 0 ? (
        <Card>
          <EmptyState
            icon={<MessageSquareIcon className="h-5 w-5" />}
            title={orderFilter ? tr('Đơn này chưa có khiếu nại.') : tr('Chưa có khiếu nại nào')}
            description={tr('Khiếu nại khi hàng hỏng, thất lạc, giao chậm')}
            action={(
              <Button size="sm" leftIcon={<PlusIcon className="h-4 w-4" />} onClick={() => setFormOpen(true)}>
                {tr('Tạo khiếu nại…')}
              </Button>
            )}
          />
        </Card>
      ) : (
        <Card className="divide-y divide-border overflow-hidden">
          {tickets.map((ticket) => {
            const answered = !!ticket.answer;
            const isNew = answered && (unseen.includes(String(ticket.id)) || unseen.includes(String(ticket.orderCode)));
            const reasonLabel = ticket.reasonName
              || TICKET_REASONS.find((item) => item.value === ticket.reason)?.label
              || tr('Lý do {{value}}', { value: ticket.reason });
            return (
              <div key={`${ticket.id}:${ticket.orderCode}`} className="flex gap-3 px-4 py-3">
                <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                  <MessageSquareIcon className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[0.8125rem] font-semibold text-foreground">
                    {ticket.orderCode}
                    <span className="font-normal text-muted-foreground"> · {reasonLabel}</span>
                  </p>
                  <p className="text-[0.6875rem] text-muted-foreground">
                    {ticket.statusName || tr('Đang xử lý')}
                    {ticket.createdAt ? ` · ${formatShipDate(ticket.createdAt)}` : ''}
                  </p>
                  {ticket.description ? (
                    <p className="mt-1.5 whitespace-pre-wrap text-xs text-foreground">{ticket.description}</p>
                  ) : null}
                  {answered ? (
                    <div className="mt-2 rounded-lg border-l-2 border-primary bg-muted/50 px-3 py-2">
                      <p className="text-[0.6875rem] font-medium text-muted-foreground">{tr('Trả lời')}</p>
                      <p className="whitespace-pre-wrap text-xs text-foreground">{ticket.answer}</p>
                    </div>
                  ) : null}
                </div>
                <div className="flex flex-shrink-0 flex-col items-end gap-1">
                  <ToneBadge tone={answered ? 'success' : 'neutral'}>
                    {answered ? tr('Có trả lời') : tr('Chờ trả lời')}
                  </ToneBadge>
                  {isNew ? <ToneBadge tone="primary">{tr('Mới')}</ToneBadge> : null}
                </div>
              </div>
            );
          })}
        </Card>
      )}
    </div>
  );
}
