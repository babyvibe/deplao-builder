/**
 * "Tạo vận đơn" form on the form kit, the same for the chat quick panel (receiver pre-filled from the conversation),
 * Trung tâm (customer picker) and the draft edit of an order. Four titled groups (sender / receiver / goods / carrier),
 * errors under each field (on blur and on save, focus goes to the first wrong field), and a footer with the fee and the
 * buttons that stays at the bottom while the form scrolls. The pure parts (validation, body, fee payer, retry after a
 * changed fee) live in orderFormLogic.ts.
 */
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { useAppStore } from '@/store/app/appStore';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useChatStore } from '@/store/chat/chatStore';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import { useShipWarehouses } from '@/hooks/integrations/useShipWarehouses';
import { shipCall, type ShipCallError } from '@/lib/integrations/nhanhship/api';
import { formatVnd } from '@/lib/integrations/nhanhship/format';
import { newAppOrderId, pageIdOf } from '../../../../../shared/integrations/nhanhship/ids';
import { isInstantQuote, receiverPoint, warehousePoint } from '../../../../../shared/integrations/nhanhship/instant';
import { codCoversFee } from '../../../../../shared/integrations/nhanhship/rate';
import type {
  RateQuote, ShipChatLocation, ShipOrderView, ShipReceiver,
} from '../../../../../shared/integrations/nhanhship/types';
import { pointOf, type GeoPoint } from '../../../../../shared/maps/googleMapsLink';
import { tr, trc } from '../../../../../shared/i18n';
import { ChevronDownIcon, PlusIcon } from '@/components/common/icons';
import { showConfirm } from '@/components/common/ConfirmDialog';
import AccountSelect from '@/components/common/accounts/AccountSelect';
import { Notice } from '@/components/settings/settingsUi';
import { Button, Checkbox, FormField, Input, NumberInput, RadioGroup, Select } from '@/components/ui';
import { digitsOf } from '@/components/ui/number-input';
import AddressPicker, { type AddressPickerValue } from '../common/AddressPicker';
import LocationField, { type GeocodeOutcome, type LocationValue } from '../common/LocationField';
import WarehouseLocationDialog from '../common/WarehouseLocationDialog';
import { SHIP_CENTER_CLOSE_EVENT } from '../center/centerTypes';
import RateTable from './RateTable';
import { InstantSection } from './InstantRates';
import {
  buildCreateOrderParams, cheapestQuote, dimensionsOf, firstErrorField, fullAddressText, lastReceiverFromOrders,
  orderFieldErrors, quoteKey, receiverAddressKey, retryWithFee, type OrderAddressValue, type OrderErrorField,
  type OrderFormValues,
} from './orderFormLogic';

export interface OrderFormProps {
  /** Page (chat account) the order is created for. Omitted → the open conversation's account. */
  accountId?: string;
  /** Conversation the order belongs to (chat panel); group chats leave the receiver empty. */
  threadId?: string | null;
  threadType?: 0 | 1 | null;
  contactName?: string | null;
  contactPhone?: string | null;
  /** Pick the page from the account list. */
  showPagePicker?: boolean;
  /** Pick the customer from the account's conversation list (Trung tâm). */
  showCustomerPicker?: boolean;
  /**
   * Trung tâm: only the customer picked in this form is attached. The conversation open behind the popup is not,
   * because that order may belong to another page.
   */
  customerOnly?: boolean;
  /** Edit an existing draft instead of creating a new order. */
  draft?: ShipOrderView | null;
  /**
   * `panel` (default): fills the chat quick panel and scrolls by itself.
   * `card`: inside a card with 1rem padding (Trung tâm, draft edit); the page scrolls and the footer sticks to it.
   */
  layout?: 'panel' | 'card';
  /** Action on the "Page này chưa dùng Ship Nhanh" notice (the chat panel's "Gắn ngay"). */
  pageAction?: React.ReactNode;
  /** "Tạo kho" / "Thêm kho": open the center's warehouse tab. Default: the `nhanhship:openCenter` window event. */
  onOpenWarehouseSettings?: () => void;
  onCreated?: (order: ShipOrderView) => void;
  onCancel?: () => void;
}

/** Errors the form shows: one per field, plus the carrier list when "Tạo và gửi hãng" has no carrier. */
type FormErrors = Partial<Record<OrderErrorField | 'carrier', string>>;

/** Receiver location of the form; `forAddress` = the address it was found for (previous order, Google). */
type FormLocation = LocationValue & { forAddress?: string };

/** Sources that only belong to the address they were found for. */
const ADDRESS_BOUND_SOURCES: ReadonlySet<LocationValue['source']> = new Set(['order', 'google', 'saved']);

/** Pause after the last address edit before Google is asked (the shop's own key, every call may cost). */
const GEOCODE_DEBOUNCE_MS = 1200;

/** Per machine: the Hoả tốc block stays open for shops that use it. */
const INSTANT_OPEN_KEY = 'nhanhship_instant_open';

function readInstantOpen(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(INSTANT_OPEN_KEY) === '1';
  } catch {
    return false;
  }
}

function saveInstantOpen(open: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(INSTANT_OPEN_KEY, open ? '1' : '0');
  } catch {}
}

/** Create-order body field for a form location source. */
function orderLocationSource(source: LocationValue['source'] | undefined): OrderFormValues['locationSource'] {
  if (!source) return null;
  return source === 'saved' ? 'order' : source;
}

/** The receiver uses the current 2-level catalog only; an old 3-level address is dropped so the shop picks again. */
function toAddressValue(value: AddressPickerValue | null): OrderAddressValue | null {
  if (!value || value.locationVer === 'v1') return null;
  const provinceId = Number(value.provinceId);
  const wardId = Number(value.wardId);
  if (!(provinceId > 0) || !(wardId > 0)) return null;
  return {
    locationVer: 'v2',
    provinceId,
    districtId: null,
    wardId,
    provinceName: value.provinceName,
    wardName: value.wardName,
  };
}

/** One group of the form: a title, then its fields 1.375rem apart (groups are 2rem apart, no dividing lines). */
function FormGroup({ title, children }: { title: string; children: React.ReactNode }) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-4">
      <h3 id={titleId} className="text-15 font-semibold text-foreground">{title}</h3>
      <div className="flex flex-col gap-[1.375rem]">{children}</div>
    </section>
  );
}

export default function OrderForm({
  accountId, threadId, threadType, contactName, contactPhone,
  showPagePicker, showCustomerPicker, customerOnly, draft, layout = 'panel', pageAction,
  onOpenWarehouseSettings, onCreated, onCancel,
}: OrderFormProps) {
  const showNotification = useAppStore(s => s.showNotification);
  const accounts = useAccountStore(s => s.accounts);
  const contactsByAccount = useChatStore(s => s.contacts);
  const hasIntegrationPermission = useEmployeeStore(s => s.hasPermission('integration'));

  const shipState = useNhanhShipStore(s => s.state);
  const orders = useNhanhShipStore(s => s.orders);
  // Warehouses the shop replaced (Nhanh keeps them active) are not offered.
  const { visible: senderAddresses } = useShipWarehouses();
  const loadSenderAddresses = useNhanhShipStore(s => s.loadSenderAddresses);
  const loadCarriers = useNhanhShipStore(s => s.loadCarriers);
  const refresh = useNhanhShipStore(s => s.refresh);
  const applyChange = useNhanhShipStore(s => s.applyChange);
  const locationSettings = useNhanhShipStore(s => s.locationSettings);
  const loadLocationSettings = useNhanhShipStore(s => s.loadLocationSettings);

  const chatAccountId = useAccountStore(s => s.activeAccountId);
  const chatThreadId = useChatStore(s => s.activeThreadId);
  const chatThreadType = useChatStore(s => s.activeThreadType);
  const uid = useId();
  const fieldId = (name: string) => `${uid}-${name}`;
  const rootRef = useRef<HTMLDivElement | null>(null);

  const isGroup = (threadType ?? chatThreadType) === 1;
  const [pickedAccountId, setPickedAccountId] = useState('');
  const pageAccountId = String(accountId || (showPagePicker ? pickedAccountId : chatAccountId) || chatAccountId || '');
  /** Conversation the form may pre-fill from; the center only ever uses an explicitly passed thread. */
  const conversationId = customerOnly ? String(threadId || '') : String(chatThreadId || '');
  const pageContacts = useMemo(
    () => (pageAccountId && contactsByAccount[pageAccountId]) || [],
    [pageAccountId, contactsByAccount],
  );
  const chatContact = useMemo(
    () => pageContacts.find((item) => String(item.contact_id) === conversationId) || null,
    [pageContacts, conversationId],
  );
  const account = accounts.find((item) => item.zalo_id === pageAccountId) || null;
  const pageId = pageAccountId ? pageIdOf(pageAccountId, account?.channel) : '';
  const page = shipState?.pages.find((item) => item.pageId === pageId) || null;
  const pageAttached = !!page;

  const isDraftEdit = !!draft?.orderCode;
  const draftLocal = draft?.local || null;

  // ── Receiver / parcel fields ────────────────────────────────────────────────
  const [receiverName, setReceiverName] = useState('');
  const [receiverPhone, setReceiverPhone] = useState('');
  const [addressText, setAddressText] = useState('');
  const [address, setAddress] = useState<OrderAddressValue | null>(null);
  /** AddressPicker reads its value once: bumped whenever the form sets the address itself (pre-fill, reset). */
  const [addressPickerKey, setAddressPickerKey] = useState(0);
  /** The shop changed the address: a late "last receiver" answer must not overwrite it. */
  const addressTouchedRef = useRef(false);
  const [receiverNote, setReceiverNote] = useState('');
  const [productDetails, setProductDetails] = useState('');
  const [weight, setWeight] = useState('');
  const [codAmount, setCodAmount] = useState('');
  const [declaredAmount, setDeclaredAmount] = useState('');
  const [allowTest, setAllowTest] = useState(false);
  const [shipFeeBy, setShipFeeBy] = useState<'sender' | 'receiver'>('receiver');
  const [length, setLength] = useState('');
  const [width, setWidth] = useState('');
  const [height, setHeight] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [senderAddressId, setSenderAddressId] = useState<number | null>(null);
  const [receiverThreadId, setReceiverThreadId] = useState<string | null>(null);

  // ── Rates / submit ──────────────────────────────────────────────────────────
  const [quotes, setQuotes] = useState<RateQuote[]>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [sending, setSending] = useState<null | 'draft' | 'carrier'>(null);
  const [errors, setErrors] = useState<FormErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [lockUntil, setLockUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const appOrderIdRef = useRef<string | null>(null);
  const prefilledRef = useRef(false);

  // ── Hoả tốc (same-day): receiver location + instant quotes ─────────────────
  const [instantOpen, setInstantOpen] = useState(readInstantOpen);
  const [location, setLocation] = useState<FormLocation | null>(null);
  const [instantQuotes, setInstantQuotes] = useState<RateQuote[]>([]);
  /** Location the customer sent in this conversation: idle → busy → done (`chatFound` = something was found). */
  const [chatLookup, setChatLookup] = useState<'idle' | 'busy' | 'done'>('idle');
  const [chatFound, setChatFound] = useState(false);
  /** Bumped by "Tìm lại": the conversation is searched again. */
  const [chatLookupSeq, setChatLookupSeq] = useState(0);
  const [autoGeocode, setAutoGeocode] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const [warehouseDialogOpen, setWarehouseDialogOpen] = useState(false);
  /** Address keys Google was already asked for (automatic lookups never repeat one, even after a failure). */
  const geocodedKeysRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    void loadSenderAddresses();
    void loadCarriers();
    void loadLocationSettings();
  }, [loadSenderAddresses, loadCarriers, loadLocationSettings]);

  // "Tạo kho" opens the warehouse list; a warehouse added there shows up when the center closes.
  const openWarehouseSettings = useCallback(() => {
    if (onOpenWarehouseSettings) {
      onOpenWarehouseSettings();
      return;
    }
    // Warehouses live in their own tab (the form keeps its warehouse picker for the current order).
    window.dispatchEvent(new CustomEvent('nhanhship:openCenter', { detail: { section: 'warehouse' } }));
  }, [onOpenWarehouseSettings]);

  useEffect(() => {
    const onCenterClose = () => { void loadSenderAddresses(true); };
    window.addEventListener(SHIP_CENTER_CLOSE_EVENT, onCenterClose);
    return () => window.removeEventListener(SHIP_CENTER_CLOSE_EVENT, onCenterClose);
  }, [loadSenderAddresses]);

  /** Sets the address from code (not from the picker) and redraws the picker with it. */
  const putAddress = useCallback((text: string, value: OrderAddressValue | null) => {
    setAddressText(text);
    setAddress(value);
    setAddressPickerKey((key) => key + 1);
  }, []);

  // Pre-fill once: the draft being edited, or the receiver of the conversation (groups stay empty).
  useEffect(() => {
    if (prefilledRef.current) return;
    prefilledRef.current = true;
    if (draftLocal?.receiver) {
      const receiver = draftLocal.receiver;
      setReceiverName(receiver.name || '');
      setReceiverPhone(receiver.mobile || '');
      // An old 3-level address cannot drive the 2-level picker: keep the street line, make the shop pick again.
      putAddress(receiver.address || '', toAddressValue({
        locationVer: receiver.locationVer || 'v2',
        provinceId: Number(receiver.provinceId || 0),
        districtId: receiver.districtId ?? null,
        wardId: Number(receiver.wardId || 0),
        provinceName: receiver.provinceName,
        districtName: receiver.districtName,
        wardName: receiver.wardName,
      }));
      setReceiverNote(receiver.note || '');
      setProductDetails(draftLocal.productDetails || '');
      setCodAmount(String(draft?.codAmount ?? ''));
      setWeight(String(draft?.weight ?? ''));
      setReceiverThreadId(draftLocal.threadId ?? null);
      const savedPoint = receiverPoint(receiver);
      if (savedPoint) {
        setLocation({
          point: savedPoint,
          source: 'saved',
          forAddress: receiverAddressKey(receiver.address, receiver),
        });
      }
      return;
    }
    if (isGroup) return;
    const resolvedThreadId = String(threadId || (customerOnly ? '' : chatThreadId) || '');
    setReceiverThreadId(resolvedThreadId || null);
    const name = contactName ?? chatContact?.alias ?? chatContact?.display_name ?? '';
    const phone = contactPhone ?? chatContact?.phone ?? '';
    if (name) setReceiverName(String(name));
    if (phone) setReceiverPhone(String(phone));
    // Address: the newest order of this conversation on this machine (DB), then the store cache as a fallback.
    const applyReceiver = (receiver: ShipReceiver | null) => {
      if (!receiver || addressTouchedRef.current) return;
      const value = toAddressValue(receiver as any);
      putAddress(receiver.address || '', value);
      // Its saved coordinates come along, bound to that address (a location the customer sent wins).
      const savedPoint = receiverPoint(receiver);
      if (savedPoint && value) {
        setLocation((current) => (current && current.source !== 'order' ? current : {
          point: savedPoint,
          source: 'order',
          forAddress: receiverAddressKey(receiver.address, value),
        }));
      }
    };
    applyReceiver(lastReceiverFromOrders(orders, resolvedThreadId, pageAccountId));
    if (resolvedThreadId && pageAccountId) {
      void shipCall<{ receiver: ShipReceiver | null }>('getLastReceiver', {
        accountId: pageAccountId,
        threadId: resolvedThreadId,
      }).then((res) => {
        if (res.ok) applyReceiver((res as { ok: true; data: { receiver: ShipReceiver | null } }).data?.receiver ?? null);
      });
    }
  }, [draftLocal, draft, isGroup, threadId, chatThreadId, customerOnly, contactName, contactPhone, chatContact, orders, pageAccountId, putAddress]);

  // Default warehouse of the page. A page default (or a picked id) missing from the list (warehouse replaced on
  // ship.nhanh.vn, a new id) falls back to the account default, then the first warehouse.
  useEffect(() => {
    if (!senderAddresses.length) return;
    if (senderAddressId !== null && senderAddresses.some((item) => item.id === senderAddressId)) return;
    const pageDefault = page?.defaultSenderAddressId;
    const listed = pageDefault !== null && pageDefault !== undefined
      && senderAddresses.some((item) => item.id === Number(pageDefault));
    const preferred = (listed ? Number(pageDefault) : null)
      ?? senderAddresses.find((item) => !!item.isDefault)?.id ?? senderAddresses[0]?.id ?? null;
    if (preferred !== null) setSenderAddressId(Number(preferred));
  }, [page, senderAddresses, senderAddressId]);

  useEffect(() => {
    if (!lockUntil) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [lockUntil]);
  const locked = lockUntil > now;
  const lockReason = locked
    ? tr('Nhanh đang bận, thử lại sau {{n}} giây', { n: Math.ceil((lockUntil - now) / 1000) })
    : undefined;

  const cod = Math.max(0, Math.round(Number(digitsOf(codAmount)) || 0));
  const weightGram = Math.max(0, Math.round(Number(digitsOf(weight)) || 0));
  const declared = Math.max(0, Math.round(Number(digitsOf(declaredAmount)) || 0));
  const dimensions = dimensionsOf({
    length: Number(digitsOf(length)) || 0,
    width: Number(digitsOf(width)) || 0,
    height: Number(digitsOf(height)) || 0,
  });
  const advancedFilled = !!(length || width || height || declaredAmount);
  const senderAddress = useMemo(
    () => senderAddresses.find((item) => item.id === senderAddressId) || null,
    [senderAddresses, senderAddressId],
  );
  const feeDecision = cod <= 0
    ? { shipFeeBy: 'receiver' as const, reason: tr('Đơn không có COD nên người nhận trả cước') }
    : { shipFeeBy, reason: null };
  const effectiveFeeBy = feeDecision.shipFeeBy;
  const allQuotes = useMemo(() => [...quotes, ...instantQuotes], [quotes, instantQuotes]);
  const selectedQuote = allQuotes.find((quote) => quoteKey(quote) === selectedKey) || null;
  const selectedInstant = isInstantQuote(selectedQuote);
  const selectedTotal = selectedQuote ? Number(selectedQuote.total) || 0 : 0;
  const addressKey = receiverAddressKey(addressText, address);
  const locationPoint: GeoPoint | null = location ? pointOf(location.point.latitude, location.point.longitude) : null;
  const shopLoses = effectiveFeeBy === 'sender' && !!selectedQuote && !codCoversFee(cod, selectedTotal, 'sender');

  const values: OrderFormValues = useMemo(() => ({
    accountId: pageAccountId,
    threadId: receiverThreadId || threadId || (customerOnly ? '' : chatThreadId) || null,
    threadType: isGroup ? 1 : 0,
    customerName: receiverName || null,
    senderAddressId,
    receiverName,
    receiverPhone,
    addressText,
    address,
    receiverNote,
    productDetails,
    weight: weightGram,
    codAmount: cod,
    declaredAmount: declared > 0 ? declared : null,
    allowTest,
    shipFeeBy: effectiveFeeBy,
    dimensions,
    carrierId: selectedQuote?.carrierId ?? 0,
    serviceId: selectedQuote?.serviceId ?? 0,
    expectedTotalFee: selectedQuote ? selectedTotal : null,
    appOrderId: appOrderIdRef.current || draft?.appOrderId || undefined,
    sendCarrier: false,
    location: locationPoint,
    locationSource: orderLocationSource(location?.source),
    instant: selectedInstant,
  }), [
    pageAccountId, receiverThreadId, threadId, chatThreadId, customerOnly, isGroup, receiverName, senderAddressId, receiverPhone,
    addressText, address, receiverNote, productDetails, weightGram, cod, declared, allowTest, effectiveFeeBy, dimensions,
    selectedQuote, selectedTotal, draft?.appOrderId, locationPoint, location?.source, selectedInstant,
  ]);

  const canRate = !!pageAttached && senderAddressId !== null && !!address && !!addressText.trim() && weightGram > 0;
  const warehouseReady = !!warehousePoint(senderAddress);
  /** Hoả tốc can be quoted: block open, no COD, both ends located, everything else filled. */
  const instantActive = instantOpen && cod <= 0 && canRate && warehouseReady && !!locationPoint;
  const isBossMachine = shipState?.isBossMachine !== false;
  const googleOn = locationSettings?.method === 'google' && !!locationSettings.googleConfigured;
  /** 1-1 conversation of this form (the customer may have sent their location there). */
  const chatThread = !isGroup && !isDraftEdit ? String(receiverThreadId || '') : '';

  // The rate table is gone: drop the old selection so the fee total never shows a quote of another parcel.
  useEffect(() => {
    if (canRate) return;
    setQuotes([]);
    setInstantQuotes([]);
    setSelectedKey(null);
  }, [canRate]);

  // Hoả tốc no longer applies (closed, COD typed, a location removed): its quotes go.
  useEffect(() => {
    if (!instantActive) setInstantQuotes([]);
  }, [instantActive]);

  // One selection over both lists: keep the shop's pick while it is listed, else the cheapest Nhanh / Thường quote.
  useEffect(() => {
    setSelectedKey((current) => {
      if (current && allQuotes.some((quote) => quoteKey(quote) === current)) return current;
      const cheapest = cheapestQuote(quotes);
      return cheapest ? quoteKey(cheapest) : null;
    });
  }, [allQuotes, quotes]);

  // A location found for another address (previous order, Google, the draft's) does not follow an address change.
  useEffect(() => {
    setLocation((current) => {
      if (!current || !ADDRESS_BOUND_SOURCES.has(current.source)) return current;
      return current.forAddress && current.forAddress === addressKey ? current : null;
    });
  }, [addressKey]);

  // Location the customer sent in the conversation (Zalo / Telegram / WhatsApp pin, a map link): looked up once per
  // conversation, again on "Tìm lại".
  useEffect(() => {
    if (!chatThread || !pageAccountId || !pageAttached) {
      setChatLookup('idle');
      setChatFound(false);
      return;
    }
    let alive = true;
    setChatLookup('busy');
    void shipCall<{ location: ShipChatLocation | null }>('findChatLocation', {
      accountId: pageAccountId,
      threadId: chatThread,
    }).then((res) => {
      if (!alive) return;
      const found = res.ok ? (res as { ok: true; data: { location: ShipChatLocation | null } }).data?.location : null;
      const point = found ? pointOf(found.latitude, found.longitude) : null;
      setChatFound(!!point);
      if (point) {
        // Newer and closer to this order than a previous order's coordinates; never over the shop's own pick.
        setLocation((current) => (current && !ADDRESS_BOUND_SOURCES.has(current.source) ? current : {
          point,
          source: 'chat',
          label: found!.label,
          approximate: !!found!.approximate,
        }));
      }
    }).finally(() => {
      if (alive) setChatLookup('done');
    });
    return () => { alive = false; };
  }, [chatThread, pageAccountId, pageAttached, chatLookupSeq]);

  const geocodeAddress = useCallback(async (): Promise<GeocodeOutcome> => {
    const query = fullAddressText(addressText, address);
    if (!query || !address) return { ok: false, message: tr('Nhập đủ địa chỉ người nhận trước') };
    const key = receiverAddressKey(addressText, address);
    const res = await shipCall<{ point: GeoPoint; approximate: boolean; formattedAddress: string | null }>('geocodeAddress', {
      address: query,
    });
    if (!res.ok) return { ok: false, message: (res as { ok: false; error: ShipCallError }).error.message };
    const point = pointOf(res.data?.point?.latitude, res.data?.point?.longitude);
    if (!point) return { ok: false, message: tr('Google chưa trả được toạ độ. Thử lại sau.') };
    return {
      ok: true,
      value: {
        point,
        source: 'google',
        label: res.data?.formattedAddress || null,
        approximate: !!res.data?.approximate,
        forAddress: key,
      } as FormLocation,
    };
  }, [addressText, address]);

  // Google on (shop's key): a filled address with no location is looked up once, after a typing pause, only while
  // hoả tốc could use it (block open, no COD, warehouse located) and after the chat had its chance.
  const geocodeReady = googleOn && instantOpen && cod <= 0 && canRate && warehouseReady && !location
    && chatLookup !== 'busy' && !!addressKey;
  useEffect(() => {
    if (!geocodeReady || geocodedKeysRef.current.has(addressKey)) return;
    let alive = true;
    let started = false;
    const key = addressKey;
    const timer = setTimeout(() => {
      started = true;
      geocodedKeysRef.current.add(key);
      setAutoGeocode({ busy: true, error: null });
      void geocodeAddress().then((outcome) => {
        if (!alive) return;
        if (outcome.ok) {
          setLocation((current) => current ?? (outcome.value as FormLocation));
          setAutoGeocode({ busy: false, error: null });
        } else {
          setAutoGeocode({ busy: false, error: (outcome as { ok: false; message: string }).message });
        }
      });
    }, GEOCODE_DEBOUNCE_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
      // The address changed while Google was asked: that answer is dropped, so is the spinner.
      if (started) setAutoGeocode((current) => (current.busy ? { busy: false, error: null } : current));
    };
  }, [geocodeReady, addressKey, geocodeAddress]);

  /** Chat panel: a short request for the customer's location goes into the composer (the shop sends it). */
  const askCustomerLocation = () => {
    const text = tr('Anh/chị gửi giúp shop vị trí nhận hàng (chia sẻ vị trí hoặc link Google Maps) để shop gọi xe giao hoả tốc nhé.');
    window.dispatchEvent(new CustomEvent('composer:insertText', { detail: { text } }));
  };

  // ── Field errors (form kit: on blur and on save, never while typing) ────────
  const clearError = useCallback((field: keyof FormErrors) => {
    setErrors((current) => (current[field] ? { ...current, [field]: undefined } : current));
  }, []);

  const fieldText: Record<OrderErrorField, string> = {
    sender: '', name: receiverName, phone: receiverPhone, area: '', street: addressText, product: productDetails, weight,
  };
  /** Leaving a field: check it when it has text or already shows an error. */
  const checkField = (field: OrderErrorField) => {
    if (!fieldText[field].trim() && !errors[field]) return;
    const message = orderFieldErrors(values)[field];
    setErrors((current) => (current[field] === message ? current : { ...current, [field]: message }));
  };

  /** Puts the cursor in the field (its first enabled control) and brings it into view. */
  const focusField = useCallback((field: keyof FormErrors) => {
    const box = rootRef.current?.querySelector<HTMLElement>(`[data-field="${field}"]`);
    const control = box?.querySelector<HTMLElement>('input:not([disabled]), button:not([disabled])');
    (control || box)?.scrollIntoView({ block: 'center' });
    control?.focus({ preventScroll: true });
  }, []);

  const resetForm = () => {
    setReceiverName('');
    setReceiverPhone('');
    putAddress('', null);
    addressTouchedRef.current = false;
    setReceiverNote('');
    setProductDetails('');
    setWeight('');
    setCodAmount('');
    setDeclaredAmount('');
    setLength('');
    setWidth('');
    setHeight('');
    setAllowTest(false);
    setErrors({});
    setLocation(null);
    setInstantQuotes([]);
    setAutoGeocode({ busy: false, error: null });
  };

  const submit = async (sendCarrier: boolean) => {
    if (sending || locked) return;
    setError(null);
    if (!pageAttached) {
      setError(tr('Page này chưa dùng Ship Nhanh'));
      return;
    }
    const found: FormErrors = orderFieldErrors(values);
    const first = firstErrorField(found);
    if (!first && sendCarrier && !selectedQuote) found.carrier = tr('Chọn một hãng vận chuyển trước khi gửi hãng');
    if (!first && !found.carrier && selectedInstant && (!locationPoint || !warehouseReady)) {
      found.carrier = tr('Hoả tốc cần vị trí người nhận và vị trí kho');
    }
    setErrors(found);
    if (first || found.carrier) {
      focusField(first || 'carrier');
      return;
    }
    // A hoả tốc order sent to the carrier calls a driver right away.
    if (sendCarrier && selectedInstant) {
      const agreed = await showConfirm({
        title: tr('Gửi hãng hoả tốc?'),
        message: tr('{{carrier}} sẽ gọi tài xế đến kho lấy hàng ngay.', { carrier: selectedQuote?.carrierName || tr('Hãng') }),
        confirmText: tr('Gửi hãng'),
        cancelText: tr('Huỷ'),
        variant: 'warning',
      });
      if (!agreed) return;
    }
    setSending(sendCarrier ? 'carrier' : 'draft');
    try {
      let params = buildCreateOrderParams({
        ...values,
        sendCarrier,
        carrierId: selectedQuote?.carrierId ?? 0,
        serviceId: selectedQuote?.serviceId ?? 0,
        expectedTotalFee: selectedQuote ? Number(selectedQuote.total) : null,
        appOrderId: appOrderIdRef.current || draft?.appOrderId || undefined,
      });
      if (!appOrderIdRef.current && !params.appOrderId) {
        appOrderIdRef.current = newAppOrderId();
        params = { ...params, appOrderId: appOrderIdRef.current };
      }
      const carrierName = selectedQuote?.carrierName || '';

      const run = async (body: typeof params) => (isDraftEdit
        ? shipCall<{ order: ShipOrderView }>('updateOrder', { orderCode: draft!.orderCode, changes: body })
        : shipCall<{ order: ShipOrderView; warning?: string | null }>('createOrder', { ...body, carrierName }));

      const failure = (r: { ok: true } | { ok: false; error: ShipCallError } | any): ShipCallError =>
        (r as { ok: false; error: ShipCallError }).error;
      let res = await run(params);
      if (!res.ok && failure(res).code === 'ERR_CARRIER_RATE' && failure(res).fees) {
        const retry = retryWithFee(params, failure(res).fees);
        params = retry;
        const agreed = await showConfirm({
          title: tr('Phí đã đổi thành {{fee}}. Tạo với phí mới?', { fee: formatVnd(retry.expectedTotalFee) }),
          confirmText: tr('Tạo với phí mới'),
          cancelText: tr('Huỷ'),
          variant: 'warning',
        });
        if (!agreed) return;
        res = await run(retry);
      }
      if (!res.ok) {
        const errorInfo = failure(res);
        setError(errorInfo.message);
        if ((errorInfo.code === 'ERR_429' || errorInfo.code === 'RATE_LIMITED') && errorInfo.retryAfter) {
          const seconds = Math.max(1, Number(errorInfo.retryAfter) || 0);
          setLockUntil(Date.now() + seconds * 1000);
        }
        return;
      }
      const order = res.data?.order;
      if (order) applyChange({ kind: 'local', accountId: order.accountId || pageAccountId, pageId: order.pageId || pageId, appOrderId: order.appOrderId, order });
      appOrderIdRef.current = null;
      setQuotes([]);
      setSelectedKey(null);
      showNotification(sendCarrier ? tr('Đã tạo vận đơn và gửi hãng') : tr('Đã lưu nháp vận đơn'), 'success');
      if (order) onCreated?.(order);
      // Form cleared; the card is already in the conversation (nhanhship:cardAdded).
      resetForm();
      void refresh();
    } finally {
      setSending(null);
    }
  };

  if (!hasIntegrationPermission) {
    return <p className="p-4 text-sm text-muted-foreground">{tr('Bạn không có quyền dùng tính năng tích hợp')}</p>;
  }

  const panel = layout === 'panel';

  return (
    <div ref={rootRef} className={cn('flex flex-col', panel && 'min-h-0 flex-1 overflow-y-auto')}>
      <div className={cn('flex flex-col gap-8', panel && 'p-4 pb-6')}>
        {!pageAttached && pageAccountId ? (
          <Notice tone="warning" action={pageAction}>{tr('Page này chưa dùng Ship Nhanh')}</Notice>
        ) : null}

        {showPagePicker ? (
          <FormField label={tr('Page tạo đơn')}>
            <AccountSelect
              accounts={accounts}
              value={pageAccountId || null}
              onChange={(id) => setPickedAccountId(id || '')}
              placeholder={tr('Chọn page')}
              triggerClassName="w-full"
              aria-label={tr('Page tạo đơn')}
            />
          </FormField>
        ) : null}

        <FormGroup title={tr('Người gửi')}>
          <FormField label={tr('Kho lấy hàng')} required htmlFor={fieldId('sender')} error={errors.sender} data-field="sender">
            {senderAddresses.length === 0 ? (
              <div className="flex min-h-10 items-center justify-between gap-3 rounded-lg border border-dashed border-border-strong px-4 py-2">
                <span className="text-13 text-muted-foreground">{tr('Chưa có kho nào')}</span>
                <Button variant="link" size="sm" leftIcon={<PlusIcon className="size-4" />} onClick={openWarehouseSettings}>
                  {tr('Tạo kho…')}
                </Button>
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                <Select
                  id={fieldId('sender')}
                  value={senderAddressId ?? ''}
                  onChange={(e) => {
                    setSenderAddressId(e.target.value ? Number(e.target.value) : null);
                    clearError('sender');
                  }}
                  placeholder={tr('Chọn kho')}
                >
                  {senderAddresses.map((item) => (
                    <option key={item.id} value={item.id}>{item.name}</option>
                  ))}
                </Select>
                <div className="flex min-w-0 items-start justify-between gap-3">
                  <p className="min-w-0 text-13 text-muted-foreground">
                    {senderAddress ? [senderAddress.mobile, senderAddress.address].filter(Boolean).join(' · ') : null}
                  </p>
                  <Button variant="link" size="sm" className="shrink-0" onClick={openWarehouseSettings}>
                    {tr('Thêm kho…')}
                  </Button>
                </div>
              </div>
            )}
          </FormField>
        </FormGroup>

        <FormGroup title={tr('Người nhận')}>
          {showCustomerPicker && pageAccountId ? (
            <FormField
              label={trc('người mua', 'Khách')}
              htmlFor={fieldId('customer')}
              hint={tr('Chọn khách để đơn gắn với hội thoại; không chọn thì đơn đứng riêng, không có thẻ trong chat.')}
            >
              <Select
                id={fieldId('customer')}
                value={receiverThreadId || ''}
                searchable
                onChange={(e) => {
                  const picked = pageContacts.find((item: any) => String(item.contact_id) === e.target.value) as any;
                  setReceiverThreadId(e.target.value || null);
                  if (picked) {
                    setReceiverName(picked.alias || picked.display_name || '');
                    setReceiverPhone(picked.phone || '');
                    clearError('name');
                    clearError('phone');
                  }
                }}
              >
                <option value="">{tr('Không gắn hội thoại')}</option>
                {pageContacts.map((item: any) => (
                  <option key={String(item.contact_id)} value={String(item.contact_id)}>
                    {item.alias || item.display_name || item.contact_id}
                    {item.phone ? <span className="text-muted-foreground"> · {item.phone}</span> : null}
                  </option>
                ))}
              </Select>
            </FormField>
          ) : null}

          <FormField label={tr('Tên người nhận')} required htmlFor={fieldId('name')} error={errors.name} data-field="name">
            <Input
              id={fieldId('name')}
              value={receiverName}
              onChange={(e) => { setReceiverName(e.target.value); clearError('name'); }}
              onBlur={() => checkField('name')}
              placeholder={tr('vd: Nguyễn Thu Hà')}
              autoComplete="off"
            />
          </FormField>
          <FormField label={tr('Số điện thoại')} required htmlFor={fieldId('phone')} error={errors.phone} data-field="phone">
            <Input
              id={fieldId('phone')}
              value={receiverPhone}
              onChange={(e) => { setReceiverPhone(e.target.value); clearError('phone'); }}
              onBlur={() => checkField('phone')}
              inputMode="tel"
              placeholder={tr('vd: 0901 234 567')}
              autoComplete="off"
            />
          </FormField>
          <FormField label={null} error={errors.area} data-field="area">
            <AddressPicker
              key={addressPickerKey}
              version="v2"
              value={address ? ({ ...address } as AddressPickerValue) : null}
              onChange={(value) => {
                const next = toAddressValue(value);
                setAddress(next);
                if (next) {
                  addressTouchedRef.current = true;
                  clearError('area');
                }
              }}
              required
            />
          </FormField>
          <FormField label={tr('Số nhà, đường')} required htmlFor={fieldId('street')} error={errors.street} data-field="street">
            <Input
              id={fieldId('street')}
              value={addressText}
              onChange={(e) => {
                addressTouchedRef.current = true;
                setAddressText(e.target.value);
                clearError('street');
              }}
              onBlur={() => checkField('street')}
              placeholder={tr('vd: 12 Nguyễn Trãi')}
              autoComplete="off"
            />
          </FormField>
          <FormField label={tr('Ghi chú cho người nhận')} htmlFor={fieldId('note')}>
            <Input
              id={fieldId('note')}
              value={receiverNote}
              onChange={(e) => setReceiverNote(e.target.value)}
              placeholder={tr('vd: Gọi trước khi giao')}
              autoComplete="off"
            />
          </FormField>
        </FormGroup>

        <FormGroup title={tr('Hàng hoá')}>
          <FormField label={tr('Sản phẩm')} required htmlFor={fieldId('product')} error={errors.product} data-field="product">
            <Input
              id={fieldId('product')}
              value={productDetails}
              onChange={(e) => { setProductDetails(e.target.value); clearError('product'); }}
              onBlur={() => checkField('product')}
              placeholder={tr('vd: 2 áo thun size M')}
              autoComplete="off"
            />
          </FormField>
          <div className="grid grid-cols-2 items-start gap-3">
            <FormField
              className="min-w-0"
              label={tr('Khối lượng')}
              required
              htmlFor={fieldId('weight')}
              error={errors.weight}
              data-field="weight"
            >
              <NumberInput
                id={fieldId('weight')}
                value={weight}
                onChange={(next) => { setWeight(next); clearError('weight'); }}
                onBlur={() => checkField('weight')}
                suffix="g"
                placeholder={tr('vd: 500')}
                maxDigits={6}
              />
            </FormField>
            <FormField className="min-w-0" label={tr('Thu hộ (COD)')} htmlFor={fieldId('cod')}>
              <NumberInput id={fieldId('cod')} value={codAmount} onChange={setCodAmount} suffix="đ" placeholder="0" />
            </FormField>
          </div>
          <Checkbox checked={allowTest} onCheckedChange={setAllowTest} label={tr('Cho người nhận xem hàng')} />

          <div className="flex flex-col">
            <button
              type="button"
              aria-expanded={advancedOpen}
              aria-controls={fieldId('advanced')}
              onClick={() => setAdvancedOpen((open) => !open)}
              className="inline-flex h-9 items-center gap-1.5 self-start rounded-lg text-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <ChevronDownIcon
                className={cn(
                  'size-4 text-subtle-foreground transition-transform duration-150 ease-[var(--ease-out)] motion-reduce:transition-none',
                  !advancedOpen && '-rotate-90',
                )}
              />
              {tr('Nâng cao')}
              {!advancedOpen && advancedFilled ? (
                <span className="text-13 font-normal text-muted-foreground">· {tr('đã nhập')}</span>
              ) : null}
            </button>
            {advancedOpen ? (
              <div id={fieldId('advanced')} className="flex flex-col gap-[1.375rem] pt-3">
                <FormField label={tr('Kích thước')} hint={tr('Đủ cả dài, rộng, cao mới tính theo kích thước')}>
                  <div className="grid grid-cols-3 gap-2">
                    <NumberInput value={length} onChange={setLength} suffix="cm" placeholder={tr('Dài')} aria-label={tr('Dài')} maxDigits={4} />
                    <NumberInput value={width} onChange={setWidth} suffix="cm" placeholder={tr('Rộng')} aria-label={tr('Rộng')} maxDigits={4} />
                    <NumberInput value={height} onChange={setHeight} suffix="cm" placeholder={trc('chiều cao', 'Cao')} aria-label={trc('chiều cao', 'Cao')} maxDigits={4} />
                  </div>
                </FormField>
                <FormField
                  label={tr('Khai giá')}
                  htmlFor={fieldId('declared')}
                  hint={tr('Khai giá để hãng vận chuyển đền bù khi bị mất hàng. Nếu không khai giá, đền tối đa 4 lần cước vận chuyển.')}
                >
                  <NumberInput id={fieldId('declared')} value={declaredAmount} onChange={setDeclaredAmount} suffix="đ" placeholder="0" />
                </FormField>
              </div>
            ) : null}
          </div>
        </FormGroup>

        <FormGroup title={tr('Hãng vận chuyển')}>
          <FormField
            label={tr('Ai trả cước')}
            hint={shopLoses ? (
              <span className="text-warning">{tr('Thu hộ thấp hơn tổng phí, shop sẽ lỗ. Tăng COD hoặc cho người nhận trả cước.')}</span>
            ) : feeDecision.reason}
          >
            <RadioGroup
              name={fieldId('fee-by')}
              orientation="horizontal"
              value={effectiveFeeBy}
              onChange={(value) => setShipFeeBy(value as 'sender' | 'receiver')}
              options={[
                { value: 'receiver', label: tr('Người nhận trả'), disabled: cod <= 0 },
                { value: 'sender', label: tr('Người gửi trả'), disabled: cod <= 0 },
              ]}
            />
          </FormField>

          <div className="flex flex-col gap-2" data-field="carrier">
            {canRate && senderAddressId !== null ? (
              <RateTable
                accountId={pageAccountId}
                senderAddressId={senderAddressId}
                receiver={{
                  name: receiverName,
                  mobile: receiverPhone,
                  address: addressText,
                  locationVer: address?.locationVer || 'v2',
                  provinceId: Number(address?.provinceId || 0),
                  districtId: address?.districtId ?? null,
                  wardId: Number(address?.wardId || 0),
                }}
                productDetails={productDetails}
                weight={weightGram}
                packageDimensions={dimensions}
                codAmount={cod}
                declaredAmount={declared > 0 ? declared : null}
                allowTest={allowTest}
                shipFeeBy={effectiveFeeBy}
                selectedKey={selectedKey}
                onSelect={(quote) => { setSelectedKey(quoteKey(quote)); clearError('carrier'); }}
                // The selection follows both lists (effect above): the cheapest one when nothing listed is picked.
                onLoaded={setQuotes}
              />
            ) : (
              <p className="text-13 text-muted-foreground">{tr('Nhập đủ thông tin bắt buộc để xem phí vận chuyển')}</p>
            )}
            {errors.carrier ? <p className="text-13 text-destructive" role="alert">{errors.carrier}</p> : null}
          </div>

          <InstantSection
            open={instantOpen}
            onOpenChange={(open) => {
              setInstantOpen(open);
              saveInstantOpen(open);
            }}
            codAmount={cod}
            warehouse={senderAddress}
            onLocateWarehouse={isBossMachine && senderAddress ? () => setWarehouseDialogOpen(true) : undefined}
            foldedHint={chatFound && location?.source === 'chat' ? tr('khách đã gửi vị trí') : null}
            locationField={(
              <LocationField
                id={fieldId('location')}
                value={location}
                onChange={(next) => {
                  setLocation(next as FormLocation | null);
                  setAutoGeocode({ busy: false, error: null });
                }}
                query={fullAddressText(addressText, address) || undefined}
                pickerTitle={receiverName.trim()
                  ? tr('Vị trí giao cho {{name}}', { name: receiverName.trim() })
                  : tr('Vị trí người nhận')}
                onGeocode={googleOn ? geocodeAddress : undefined}
                busyText={chatLookup === 'busy' && !location
                  ? tr('Đang tìm vị trí khách gửi trong chat...')
                  : autoGeocode.busy && !location ? tr('Google đang tìm toạ độ theo địa chỉ...') : null}
                footer={(
                  <>
                    {autoGeocode.error ? <p className="text-13 text-warning">{autoGeocode.error}</p> : null}
                    {chatThread && chatLookup === 'done' && !chatFound ? (
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="text-13 text-muted-foreground">{tr('Khách chưa gửi vị trí trong chat.')}</span>
                        {panel && !customerOnly ? (
                          <Button variant="link" size="sm" onClick={askCustomerLocation}>{tr('Xin vị trí')}</Button>
                        ) : null}
                        <Button variant="link" size="sm" onClick={() => setChatLookupSeq((n) => n + 1)}>
                          {tr('Tìm lại')}
                        </Button>
                      </div>
                    ) : null}
                  </>
                )}
              />
            )}
            quoteProps={canRate && senderAddressId !== null && address ? {
              accountId: pageAccountId,
              senderAddressId,
              receiver: {
                name: receiverName,
                mobile: receiverPhone,
                address: addressText,
                locationVer: address.locationVer || 'v2',
                provinceId: Number(address.provinceId || 0),
                districtId: address.districtId ?? null,
                wardId: Number(address.wardId || 0),
                ...(locationPoint ? { latitude: locationPoint.latitude, longitude: locationPoint.longitude } : {}),
              },
              productDetails,
              weight: weightGram,
              packageDimensions: dimensions,
              declaredAmount: declared > 0 ? declared : null,
              allowTest,
              selectedKey,
              onSelect: (quote) => { setSelectedKey(quoteKey(quote)); clearError('carrier'); },
              onLoaded: setInstantQuotes,
            } : null}
          />
        </FormGroup>
      </div>

      {isBossMachine ? (
        <WarehouseLocationDialog
          open={warehouseDialogOpen}
          onOpenChange={setWarehouseDialogOpen}
          warehouse={senderAddress}
          onSaved={(created) => {
            setSenderAddressId(created.id);
            clearError('sender');
          }}
        />
      ) : null}

      <div
        className={cn(
          'sticky bottom-0 z-10 flex flex-col gap-2.5 border-t border-border bg-card px-4 py-3',
          // Panel: at the bottom even when the form is short. Card: reaches the card's edges (the card has 1rem padding).
          panel ? 'mt-auto' : '-mx-4 -mb-4 mt-8 rounded-b-xl',
        )}
      >
        {error ? <p className="text-13 text-destructive" role="alert">{error}</p> : null}
        {locked ? <p className="text-13 text-muted-foreground">{lockReason}</p> : null}
        {selectedQuote ? (
          <div className="flex min-w-0 items-baseline justify-between gap-3">
            <span className="min-w-0 truncate text-13 text-muted-foreground">
              {tr('Phí vận chuyển')}
              {selectedQuote.carrierName ? ` · ${selectedQuote.carrierName}` : ''}
              {selectedInstant ? ` · ${tr('Hoả tốc')}` : ''}
            </span>
            <span className="shrink-0 text-sm font-semibold tabular-nums text-foreground">{formatVnd(selectedTotal)}</span>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {onCancel ? (
            <Button variant="ghost" onClick={onCancel} disabled={!!sending}>{tr('Huỷ')}</Button>
          ) : null}
          <Button
            variant="secondary"
            loading={sending === 'draft'}
            disabled={sending === 'carrier' || locked}
            title={lockReason}
            onClick={() => void submit(false)}
          >
            {tr('Lưu nháp')}
          </Button>
          <Button
            loading={sending === 'carrier'}
            disabled={sending === 'draft' || locked}
            title={lockReason}
            onClick={() => void submit(true)}
          >
            {tr('Tạo và gửi hãng')}
          </Button>
        </div>
      </div>
    </div>
  );
}
