/**
 * Ship Nhanh adapter (type 'nhanhship'): every action of section 3.7 of the app contract.
 * The app never stores a Nhanh token; each call goes through the Deplao server with this machine's x-ship-key.
 */
import { IntegrationAdapter, TestResult, type IntegrationConfig } from '../IntegrationAdapter';
import { cloudSettings } from '../../cloudflare/cloudSettings';
import { tr } from '../../../shared/i18n';
import {
  MAX_TICKET_IMAGE_BYTES, MAX_TICKET_IMAGES, NHANH_SHIP_TYPE, SERVICE_TYPES,
} from '../../../shared/integrations/nhanhship/constants';
import { normalizeSenderAddress, receiverPoint, warehousePoint } from '../../../shared/integrations/nhanhship/instant';
import { markReplacedWarehouses, warehouseDataKey } from '../../../shared/integrations/nhanhship/warehouses';
import { samePoint } from '../../../shared/maps/googleMapsLink';
import { LOCATION_MSG_TYPES, locationOfMessage } from '../../../shared/chat/messageLocation';
import { resolveMapsLink } from '../../maps/mapsLinkResolver';
import {
  GEOCODE_TEST_ADDRESS, geocodeWithGoogle, looksLikeGoogleApiKey, type GeocodeResult,
} from '../../maps/googleGeocoder';
import { accountIdOfPage, newAppOrderId, pageIdOf, shipChannelOf } from '../../../shared/integrations/nhanhship/ids';
import { quoteTotal } from '../../../shared/integrations/nhanhship/rate';
import { statusGroupOf } from '../../../shared/integrations/nhanhship/status';
import { shipErrorMessage } from '../../../shared/integrations/nhanhship/errors';
import type {
  NhanhShipState, RateQuote, ShipActionError, ShipLocationMethod, ShipLocationSettingsView, ShipOrderView, ShipReceiver,
} from '../../../shared/integrations/nhanhship/types';
import { NhanhShipApi, NhanhShipError } from '../nhanhship/NhanhShipApi';
import type { NhanhShipServiceLike } from '../nhanhship/NhanhShipService';
import NhanhShipService from '../nhanhship/NhanhShipService';
import {
  BOSS_ONLY_SHIP_ACTIONS, assertPageAllowed, filterPages, resolveShipScope, type ResolvedShipScope,
} from '../nhanhship/shipScope';
import {
  applyServerOrder, countSendFailed, getByAppOrderId, getByOrderCode, lastReceiverForThread, listConversationOrders,
  markCreateError, markNotified, markSendResult, searchLocal, toShipOrderView, upsertCreating, serverOnlyView,
  type ApplyServerOrderInput, type ShipDb, type ShipOrderRow,
} from '../nhanhship/shippingOrdersRepo';
import { insertShipOrderCard } from '../nhanhship/shipCard';

type ShipParams = Record<string, any>;

/**
 * shipment/rate answers 422 "receiver.name required / receiver.mobile required" without them, even for a quote.
 * A lookup without a customer (Tra cước, a form not filled yet) sends these; the fee does not depend on them.
 */
const RATE_PLACEHOLDER_NAME = 'Tra cước';
const RATE_PLACEHOLDER_MOBILE = '0900000000';

/** How far back findChatLocation looks for a location the customer sent. */
const CHAT_LOCATION_DAYS = 7;
/** Rows read by findChatLocation (newest first) and short links followed at most. */
const CHAT_LOCATION_ROWS = 8;
const CHAT_LOCATION_LINKS = 2;

const SENDER_ADDRESS_FIELDS = [
  'name', 'mobile', 'address', 'cityIdV1', 'districtIdV1', 'wardIdV1', 'provinceId', 'wardId',
  'longitude', 'latitude', 'isDefault',
] as const;

function stripUndefined<T extends Record<string, any>>(value: T): T {
  const out: Record<string, any> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined) out[key] = item;
  }
  return out as T;
}

function fail(code: string, error?: string, extra: Partial<ShipActionError> = {}): ShipActionError {
  return { success: false, error: error || shipErrorMessage({ code }), code, ...extra };
}

function localDay(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Vietnamese reason for a refused key (Google's own error text is English). */
function googleDeniedMessage(detail?: string): string {
  const text = String(detail || '');
  if (/billing/i.test(text)) return tr('Dự án Google Cloud chưa bật thanh toán (Billing).');
  if (/not authorized|not activated|has not been used|disabled|not enabled/i.test(text)) {
    return tr('Dự án Google Cloud chưa bật Geocoding API.');
  }
  if (/referer|referrer|ip address|restriction/i.test(text)) {
    return tr('Key đang giới hạn theo trang web hoặc IP. Chỉ giới hạn theo API (Geocoding API).');
  }
  if (/invalid/i.test(text)) return tr('Key không đúng.');
  return tr('Google từ chối key này.');
}

function geocodeFailure(result: Extract<GeocodeResult, { ok: false }>): ShipActionError {
  switch (result.code) {
    case 'NOT_FOUND':
      return fail('GEOCODE_NOT_FOUND', tr('Google không tìm thấy địa chỉ này. Chọn vị trí trên bản đồ.'));
    case 'QUOTA':
      return fail('GEOCODE_QUOTA', tr('Key Google đã hết lượt hoặc bị giới hạn. Xem hạn mức trong Google Cloud.'));
    case 'NETWORK':
      return fail('GEOCODE_NETWORK', tr('Không gọi được Google. Kiểm tra mạng rồi thử lại.'));
    case 'DENIED':
      return fail('GEOCODE_DENIED', googleDeniedMessage(result.detail));
    default:
      return fail('GEOCODE_FAILED', tr('Google chưa trả được toạ độ. Thử lại sau.'));
  }
}

function looksLikeLocalSearch(q: string): boolean {
  const text = String(q || '').trim();
  if (!text) return false;
  if (/\s/.test(text)) return true;
  const compact = text.replace(/[.\-]/g, '');
  return /^\+?\d{9,12}$/.test(compact);
}

export class NhanhShipAdapter extends IntegrationAdapter {
  readonly type = NHANH_SHIP_TYPE;
  readonly name = 'Ship Nhanh';

  private readonly service: NhanhShipServiceLike;
  private readonly dbFactory: () => ShipDb;
  private codCache = new Map<string, { at: number; value: { total: number; days: Array<{ day: string; amount: number }> } }>();

  constructor(
    config: IntegrationConfig,
    service?: NhanhShipServiceLike,
    dbFactory?: () => ShipDb,
  ) {
    super(config);
    this.service = service || NhanhShipService.getInstance();
    this.dbFactory = dbFactory || (() => NhanhShipService.getInstance().shipDb());
  }

  private db(): ShipDb {
    return this.dbFactory();
  }

  /**
   * applyServerOrder + the automatic customer notice. A status written here (create, update, send, cancel, delete,
   * detail refresh) would look unchanged when the wire message arrives later, so the notice rules run now.
   */
  private applyOrder(db: ShipDb, input: ApplyServerOrderInput): ShipOrderRow | null {
    const before = input.appOrderId
      ? getByAppOrderId(db, input.appOrderId)
      : input.orderCode ? getByOrderCode(db, input.orderCode) : null;
    const updated = applyServerOrder(db, input);
    if (updated) {
      this.service.notifyOrderChanged({
        appOrderId: updated.app_order_id,
        row: updated,
        prevStatusGroup: before?.status_group ?? null,
        updatedAt: typeof input.updatedAt === 'string' ? input.updatedAt : undefined,
      });
    }
    return updated;
  }

  private api(): NhanhShipApi {
    return this.service.api();
  }

  async testConnection(): Promise<TestResult> {
    try {
      const state = await this.service.refreshConnection();
      if (state.status === 'connected') return { success: true, message: tr('Kết nối Ship Nhanh thành công') };
      return { success: false, message: tr('Chưa kết nối được Ship Nhanh ({{status}})', { status: state.status }) };
    } catch (err: any) {
      return { success: false, message: err?.message || tr('Không kiểm tra được kết nối Ship Nhanh') };
    }
  }

  async executeAction(action: string, params: ShipParams): Promise<any> {
    const scope = resolveShipScope(params);
    const clean = { ...(params || {}) };
    delete clean._scope;
    delete clean._fromRelay;

    if (scope.isEmployee && BOSS_ONLY_SHIP_ACTIONS.has(action)) {
      return fail('BOSS_ONLY');
    }
    try {
      return await this.run(action, clean, scope);
    } catch (err) {
      if (err instanceof NhanhShipError) {
        this.service.noteApiError(err);
        return {
          success: false,
          error: shipErrorMessage(err),
          code: err.code,
          httpStatus: err.httpStatus,
          retryAfter: err.retryAfter,
          fees: err.fees,
          messages: err.messages,
        };
      }
      throw err;
    }
  }

  private async run(action: string, params: ShipParams, scope: ResolvedShipScope): Promise<any> {
    switch (action) {
      case 'getConnection': return this.getConnection(params, scope);
      case 'listPages': return this.listPages(scope);
      case 'attachPage': return this.attachPage(params);
      case 'updatePage': return this.updatePage(params);
      case 'detachPage': return this.detachPage(params);
      case 'getLocations': return this.getLocations(params);
      case 'getProvinces': return this.provinces(params);
      case 'getDistricts': return this.districts(params);
      case 'getWards': return this.wards(params);
      case 'getCarriers': return this.getCarriers();
      case 'getSenderAddresses': return this.getSenderAddresses();
      case 'addSenderAddress': return this.addSenderAddress(params);
      case 'replaceSenderAddress': return this.replaceSenderAddress(params);
      case 'calculateFee': return this.calculateFee(params, scope);
      case 'createOrder': return this.createOrder(params, scope);
      case 'updateOrder': return this.updateOrder(params, scope);
      case 'sendOrder': return this.sendOrder(params, scope);
      case 'cancelOrder': return this.cancelOrder(params, scope);
      case 'deleteOrder': return this.deleteOrder(params, scope);
      case 'getOrder':
      case 'getTracking': return this.getOrder(params, scope);
      case 'getLocalOrder': return this.getLocalOrder(params, scope);
      case 'getLastReceiver': return this.getLastReceiver(params, scope);
      case 'listThreadOrders': return this.listThreadOrders(params, scope);
      case 'listOrders': return this.listOrders(params, scope);
      case 'getOrdersSummary': return this.getOrdersSummary(params, scope);
      case 'getStats': return this.getStats(params, scope);
      case 'listTickets': return this.listTickets(params, scope);
      case 'createTicket': return this.createTicket(params, scope);
      case 'markNotified': return this.markNotifiedAction(params, scope);
      case 'findChatLocation': return this.findChatLocation(params, scope);
      case 'geocodeAddress': return this.geocodeAddress(params);
      case 'getLocationSettings': return this.getLocationSettings(scope);
      case 'saveLocationSettings': return this.saveLocationSettings(params);
      default:
        throw new Error(tr('Ship Nhanh không hỗ trợ action: {{action}}', { action }));
    }
  }

  // ─── Connection / pages ────────────────────────────────────────────────────

  private async getConnection(params: ShipParams, scope: ResolvedShipScope): Promise<any> {
    if (params.refresh) await this.service.refreshConnection();
    const state = this.service.getState();
    const pages = filterPages(scope, state.pages);
    const view: NhanhShipState = {
      ...state,
      pages,
      isBossMachine: scope.isEmployee ? false : state.isBossMachine,
    };
    return { state: view };
  }

  private listPages(scope: ResolvedShipScope): any {
    return { pages: filterPages(scope, this.service.getPages()) };
  }

  private checkAccount(scope: ResolvedShipScope, accountId: unknown): ShipActionError | null {
    if (!scope.isEmployee) return null;
    const id = String(accountId ?? '').trim();
    if (!id || !scope.accountIds.includes(id)) {
      return fail('PAGE_FORBIDDEN', tr('Page này không thuộc quyền của bạn'));
    }
    return null;
  }

  private async attachPage(params: ShipParams): Promise<any> {
    const accountId = String(params.accountId || '').trim();
    if (!accountId) throw new Error(tr('Thiếu accountId để gắn page'));
    const channel = shipChannelOf(this.service.accountChannelOf(accountId));
    const pageId = pageIdOf(accountId, channel);
    const body: Record<string, any> = { channel };
    if (params.defaultSenderAddressId !== undefined) body.defaultSenderAddressId = Number(params.defaultSenderAddressId);
    const page = await this.api().putPage(pageId, body as any);
    await this.service.refreshConnection();
    return { page };
  }

  private async updatePage(params: ShipParams): Promise<any> {
    const pageId = String(params.pageId || '').trim();
    if (!pageId) throw new Error(tr('Thiếu pageId để cập nhật page'));
    const known = this.service.findPageByPageId(pageId);
    const body: Record<string, any> = { channel: known?.channel || 'zalo' };
    // Older servers replace the whole page row on PUT: always send both settings, the one not being changed
    // taken from the page we know, so saving customer notices does not drop the default warehouse (and back).
    if (params.defaultSenderAddressId !== undefined) {
      body.defaultSenderAddressId = params.defaultSenderAddressId === null ? null : Number(params.defaultSenderAddressId);
    } else if (known) {
      body.defaultSenderAddressId = known.defaultSenderAddressId ?? null;
    }
    if (params.notifyCustomer !== undefined) body.notifyCustomer = params.notifyCustomer;
    else if (known) body.notifyCustomer = known.notifyCustomer ?? null;
    const page = await this.api().putPage(pageId, body as any);
    await this.service.refreshConnection();
    return { page };
  }

  private async detachPage(params: ShipParams): Promise<any> {
    const pageId = String(params.pageId || '').trim();
    if (!pageId) throw new Error(tr('Thiếu pageId để gỡ page'));
    await this.api().deletePage(pageId);
    await this.service.refreshConnection();
    return { deleted: true };
  }

  // ─── Catalog ───────────────────────────────────────────────────────────────

  private async getLocations(params: ShipParams): Promise<any> {
    const data = await this.api().getLocations({
      version: params.version || 'v2',
      type: params.type || 'PROVINCE',
      parentId: params.parentId,
    });
    return { items: data.items || [], version: data.version, type: data.type, parentId: data.parentId };
  }

  private async provinces(params: ShipParams): Promise<any> {
    const data = await this.api().getLocations({ version: params.version || 'v2', type: 'PROVINCE' });
    return { items: data.items || [] };
  }

  private async districts(params: ShipParams): Promise<any> {
    const data = await this.api().getLocations({ version: 'v1', type: 'DISTRICT', parentId: params.provinceId });
    return { items: data.items || [] };
  }

  private async wards(params: ShipParams): Promise<any> {
    const districtId = params.districtId;
    const version = params.version || (districtId ? 'v1' : 'v2');
    const data = await this.api().getLocations({
      version,
      type: 'WARD',
      parentId: districtId ?? params.provinceId,
    });
    return { items: data.items || [] };
  }

  private async getCarriers(): Promise<any> {
    const data = await this.api().getCarriers();
    return { items: data.items || [] };
  }

  /** Every active warehouse; the ones the shop replaced carry `replacedBy` (the app hides them, see warehouses.ts). */
  private async getSenderAddresses(): Promise<any> {
    const data = await this.api().getSenderAddresses();
    const items = markReplacedWarehouses(data.items || [], this.service.getReplacedWarehouses?.() ?? {});
    return { items, next: data.next ?? null };
  }

  private senderAddressBody(params: ShipParams): Record<string, any> {
    const body: Record<string, any> = {};
    for (const field of SENDER_ADDRESS_FIELDS) {
      if (params[field] !== undefined) body[field] = params[field];
    }
    return body;
  }

  private async addSenderAddress(params: ShipParams): Promise<any> {
    const data = await this.api().addSenderAddress(this.senderAddressBody(params));
    return { address: data.address, duplicate: !!data.duplicate };
  }

  /**
   * Edits warehouse `replaceId`. Nhanh has no edit call (ship.nhanh.vn itself makes a new id), so: add the new data as
   * a new warehouse, record the old one as replaced (listed with `replacedBy` from now on; it stays active on Nhanh,
   * which has no stop call either), then move the pages that picked up there. A page that did not move keeps the old
   * warehouse listed until it is moved by hand.
   */
  private async replaceSenderAddress(params: ShipParams): Promise<any> {
    const oldId = Number(params.replaceId);
    if (!Number.isInteger(oldId) || oldId <= 0) {
      return fail('INVALID_FORM_FIELDS', tr('Thiếu kho cần sửa.'));
    }
    const body = this.senderAddressBody(params);
    const data = await this.api().addSenderAddress(body);
    let created = data.address ? normalizeSenderAddress(data.address) : null;
    if (!(Number(created?.id) > 0)) {
      // The answer had no id: the newest listed warehouse with exactly this data.
      const wanted = normalizeSenderAddress(body);
      const listed = ((await this.api().getSenderAddresses()).items || []).map(normalizeSenderAddress);
      created = listed
        .filter((item) => item.id !== oldId
          && warehouseDataKey(item) === warehouseDataKey(wanted)
          && samePoint(warehousePoint(item), warehousePoint(wanted)))
        .sort((a, b) => b.id - a.id)[0] ?? null;
    }
    const newId = Number(created?.id) || 0;
    if (!created || newId <= 0 || newId === oldId) {
      return fail('NHANH_UNAVAILABLE', tr('Đã gửi kho mới nhưng Ship Nhanh chưa trả mã kho. Mở lại mục Kho lấy hàng sau ít phút.'));
    }
    this.service.saveReplacedWarehouse?.(oldId, newId);

    let moved = 0;
    let failed = 0;
    for (const page of this.service.getPages()) {
      if (Number(page.defaultSenderAddressId) !== oldId) continue;
      try {
        // Both settings, as updatePage does (older servers replace the whole page row).
        await this.api().putPage(page.pageId, {
          channel: page.channel || 'zalo',
          defaultSenderAddressId: newId,
          notifyCustomer: page.notifyCustomer ?? null,
        });
        moved += 1;
      } catch (err) {
        if (err instanceof NhanhShipError) this.service.noteApiError(err);
        failed += 1;
      }
    }
    if (moved || failed) await this.service.refreshConnection();
    return { address: created, replacedId: oldId, moved, failed, duplicate: !!data.duplicate };
  }

  // ─── Rate ──────────────────────────────────────────────────────────────────

  /** `withCoordinates`: same-day (hoả tốc) requests, where Nhanh needs the receiver latitude / longitude. */
  private shippingLocation(receiver: Partial<ShipReceiver>, withCoordinates = false): Record<string, any> {
    const location: Record<string, any> = {
      locationVer: receiver.locationVer || 'v2',
      provinceId: receiver.provinceId,
      wardId: receiver.wardId,
      address: receiver.address,
    };
    if ((receiver.locationVer || 'v2') === 'v1' && receiver.districtId) location.districtId = receiver.districtId;
    const point = withCoordinates ? receiverPoint(receiver) : null;
    if (point) {
      location.latitude = point.latitude;
      location.longitude = point.longitude;
    }
    return location;
  }

  private rateRequest(params: ShipParams): Record<string, any> {
    const receiver = (params.receiver || {}) as Partial<ShipReceiver>;
    const extra: Record<string, any> = {};
    if (params.allowTest !== undefined) extra.allowTest = !!params.allowTest;
    if (params.declaredAmount !== undefined && params.declaredAmount !== null) {
      extra.declaredSetting = true;
      extra.declaredAmount = Number(params.declaredAmount);
    }
    const request: Record<string, any> = {
      senderAddressId: params.senderAddressId,
      receiver: {
        // Required by shipment/rate even for a quote, though neither changes the fee (Tra cước has no customer).
        name: String(receiver.name || '').trim() || RATE_PLACEHOLDER_NAME,
        mobile: String(receiver.mobile || '').trim() || RATE_PLACEHOLDER_MOBILE,
        shippingLocation: this.shippingLocation(receiver, Number(params.serviceType) === SERVICE_TYPES.instant),
      },
      productDetails: params.productDetails,
      weight: params.weight,
      codAmount: Number(params.codAmount || 0),
    };
    if (params.packageDimensions) request.packageDimensions = params.packageDimensions;
    if (Object.keys(extra).length) request.carrierExtraServices = extra;
    if (params.shipFeeBy) request.shipFeeBy = params.shipFeeBy;
    const carrierIds = params.carrierIds ?? params.carrierId;
    if (carrierIds !== undefined && carrierIds !== null) {
      request.carrierIds = Array.isArray(carrierIds) ? carrierIds.map(Number) : [Number(carrierIds)];
    }
    if (params.serviceType !== undefined) request.serviceType = Number(params.serviceType);
    return stripUndefined(request);
  }

  private async calculateFee(params: ShipParams, scope: ResolvedShipScope): Promise<any> {
    const accountId = String(params.accountId || '').trim();
    if (!accountId) throw new Error(tr('Thiếu accountId để tính phí'));
    const denied = this.checkAccount(scope, accountId);
    if (denied) return denied;
    const page = this.service.getPageForAccount(accountId);
    if (!page) return fail('PAGE_NOT_ATTACHED');

    const request = this.rateRequest(params);
    const data = await this.api().rate(page.pageId, request);
    // An Instant request (serviceType 5) only returns Instant quotes, even when an item omits its type.
    const askedType = request.serviceType !== undefined ? Number(request.serviceType) : undefined;
    const quotes: RateQuote[] = (data.items || []).map((item: any) => {
      const shipFee = Number(item.shipFee || 0);
      const codFee = Number(item.codFee || 0);
      const declaredFee = Number(item.declaredFee || 0);
      return {
        carrierId: Number(item.carrierId || 0),
        carrierName: String(item.carrierName || ''),
        serviceId: Number(item.serviceId || 0),
        serviceName: item.serviceName || undefined,
        serviceType: item.serviceType !== undefined && item.serviceType !== null ? Number(item.serviceType) : askedType,
        logo: item.logo || undefined,
        shipFee,
        codFee,
        declaredFee,
        nhanhTotalFee: Number(item.totalFee || 0),
        total: quoteTotal({ shipFee, codFee, declaredFee }),
        estimate: item.serviceDescription || item.durationEstimate || undefined,
      };
    });
    quotes.sort((a, b) => a.total - b.total);
    return { quotes };
  }

  // ─── Orders ────────────────────────────────────────────────────────────────

  /** shipment/create body: carrier uses `carrier.id` (never carrier.carrierId, that is the Nhanh response only). */
  private createRequest(params: ShipParams): Record<string, any> {
    const receiver = (params.receiver || {}) as Partial<ShipReceiver>;
    const request: Record<string, any> = {
      senderAddressId: params.senderAddressId,
      receiver: {
        name: receiver.name,
        mobile: receiver.mobile,
        shippingLocation: this.shippingLocation(receiver, !!params.instant),
      },
      productDetails: params.productDetails,
      weight: params.weight,
      codAmount: Number(params.codAmount || 0),
      carrier: { id: Number(params.carrierId), serviceId: Number(params.serviceId) },
      shipFeeBy: params.shipFeeBy || 'receiver',
      sendCarrier: params.sendCarrier ? 1 : 0,
    };
    if (receiver.note) request.receiver.note = receiver.note;
    if (params.packageDimensions) request.packageDimensions = params.packageDimensions;
    if (params.description) request.description = params.description;
    if (params.promoCode) request.carrier.promoCode = params.promoCode;
    const extra: Record<string, any> = {};
    if (params.allowTest !== undefined) extra.allowTest = !!params.allowTest;
    if (params.declaredAmount !== undefined && params.declaredAmount !== null) {
      extra.declaredSetting = true;
      extra.declaredAmount = Number(params.declaredAmount);
    }
    if (Object.keys(extra).length) request.carrierExtraServices = extra;
    if (params.expectedTotalFee !== undefined && params.expectedTotalFee !== null) {
      request.expectedTotalFee = Number(params.expectedTotalFee);
    }
    return stripUndefined(request);
  }

  private async createOrder(params: ShipParams, scope: ResolvedShipScope): Promise<any> {
    const accountId = String(params.accountId || '').trim();
    if (!accountId) throw new Error(tr('Thiếu accountId để tạo vận đơn'));
    const denied = this.checkAccount(scope, accountId);
    if (denied) return denied;

    const channel = this.service.accountChannelOf(accountId) || 'zalo';
    const pageId = pageIdOf(accountId, channel);
    const page = this.service.findPageByPageId(pageId) || this.service.getPageForAccount(accountId);
    if (!page) return fail('PAGE_NOT_ATTACHED');

    const appOrderId = String(params.appOrderId || '').trim() || newAppOrderId();
    const receiver = (params.receiver || null) as ShipReceiver | null;
    // Google Geocoding results may not be kept (Google terms): this machine stores the receiver without them.
    const storedReceiver = receiver && params.locationSource === 'google'
      ? (({ latitude: _lat, longitude: _lng, ...rest }) => rest)(receiver) as ShipReceiver
      : receiver;
    const now = Date.now();
    const db = this.db();
    upsertCreating(db, {
      appOrderId,
      accountId,
      pageId: page.pageId,
      channel,
      threadId: params.threadId ?? null,
      threadType: params.threadType ?? null,
      customerName: params.customerName ?? null,
      receiver: storedReceiver,
      productDetails: params.productDetails ?? null,
      codAmount: Number(params.codAmount || 0),
      shipFeeBy: params.shipFeeBy || null,
      senderAddressId: params.senderAddressId ?? null,
      weight: params.weight ?? null,
      createdBy: scope.isEmployee ? scope.employeeName : '',
      source: params.source || 'app',
      now,
    });

    const body: Record<string, any> = {
      pageId: page.pageId,
      channel,
      appOrderId,
      source: params.source || 'app',
      createdBy: scope.isEmployee ? scope.employeeName : '',
      machineId: cloudSettings.peek().machineId,
      request: this.createRequest(params),
    };

    let result: { order: any; warning?: string | null; reused?: boolean };
    try {
      result = await this.api().createOrder(body);
    } catch (err) {
      if (err instanceof NhanhShipError) {
        // The draft keeps `creating`; the renderer keeps the appOrderId to retry.
        markCreateError(db, appOrderId, shipErrorMessage(err));
      }
      throw err;
    }

    const order = result.order || {};
    const updated = this.applyOrder(db, {
      appOrderId: order.appOrderId || appOrderId,
      orderCode: order.orderCode,
      status: order.status,
      statusGroup: order.statusGroup || statusGroupOf(order.status),
      statusName: order.statusName,
      carrierId: order.carrierId,
      serviceId: order.serviceId,
      carrierCode: order.carrierCode,
      codAmount: order.codAmount,
      fees: order.fees,
      weight: order.weight,
      updatedAt: order.updatedAt,
    });
    markSendResult(db, appOrderId, result.warning || null);

    const view = updated
      ? toShipOrderView(updated)
      : this.viewFromServer(order, accountId, page.pageId, channel);

    if (params.threadId) {
      insertShipOrderCard(db, {
        appOrderId,
        accountId,
        threadId: String(params.threadId),
        threadType: params.threadType === 1 ? 1 : 0,
        orderCode: view.orderCode,
        carrierName: params.carrierName ?? null,
        codAmount: view.codAmount,
        timestamp: now,
      });
    }

    this.service.emitLocalChange({
      kind: 'local',
      accountId,
      pageId: page.pageId,
      appOrderId,
      orderCode: view.orderCode || undefined,
      order: view,
      prevStatusGroup: 'creating',
      prevTotalFee: null,
    });

    return { order: view, warning: result.warning || null, reused: !!result.reused };
  }

  private viewFromServer(order: any, accountId: string, pageId: string, channel: string): ShipOrderView {
    return serverOnlyView({
      appOrderId: String(order.appOrderId || ''),
      orderCode: order.orderCode ?? null,
      pageId,
      accountId,
      channel,
      carrierId: order.carrierId ?? null,
      serviceId: order.serviceId ?? null,
      carrierCode: order.carrierCode ?? null,
      status: order.status ?? null,
      statusGroup: order.statusGroup || statusGroupOf(order.status),
      statusName: order.statusName ?? null,
      codAmount: Number(order.codAmount || 0),
      fees: order.fees || {},
      weight: order.weight ?? null,
      source: order.source || 'app',
      createdBy: order.createdBy || '',
      sentAt: order.sentAt ?? null,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
    });
  }

  /** shipment/update body: only the fields present (merge is one level on Nhanh's side). */
  private updateRequest(changes: ShipParams): Record<string, any> {
    const request: Record<string, any> = {};
    if (changes.senderAddressId !== undefined) request.senderAddressId = Number(changes.senderAddressId);
    if (changes.productDetails !== undefined) request.productDetails = changes.productDetails;
    if (changes.weight !== undefined) request.weight = Number(changes.weight);
    if (changes.codAmount !== undefined) request.codAmount = Number(changes.codAmount);
    if (changes.description !== undefined) request.description = changes.description;
    if (changes.packageDimensions !== undefined) request.packageDimensions = changes.packageDimensions;
    if (changes.shipFeeBy !== undefined) request.shipFeeBy = changes.shipFeeBy;
    if (changes.receiver) {
      const receiver = changes.receiver as Partial<ShipReceiver>;
      const block: Record<string, any> = { ...receiver };
      delete block.provinceName;
      delete block.districtName;
      delete block.wardName;
      // Coordinates only travel inside shippingLocation, and only for a same-day (hoả tốc) carrier.
      delete block.latitude;
      delete block.longitude;
      // The form sends no note when the box is empty: an update clears the note on Nhanh's side.
      block.note = receiver.note ? receiver.note : null;
      block.shippingLocation = this.shippingLocation(receiver, !!changes.instant);
      request.receiver = stripUndefined(block);
    }
    if (changes.carrierId !== undefined || changes.serviceId !== undefined || changes.promoCode !== undefined) {
      const carrier: Record<string, any> = {};
      if (changes.carrierId !== undefined) carrier.id = Number(changes.carrierId);
      if (changes.serviceId !== undefined) carrier.serviceId = Number(changes.serviceId);
      if (changes.promoCode !== undefined) carrier.promoCode = changes.promoCode;
      request.carrier = carrier;
    }
    const extra: Record<string, any> = {};
    if (changes.allowTest !== undefined) extra.allowTest = !!changes.allowTest;
    if (changes.declaredAmount !== undefined) {
      extra.declaredSetting = changes.declaredAmount !== null;
      extra.declaredAmount = changes.declaredAmount === null ? null : Number(changes.declaredAmount);
    }
    if (Object.keys(extra).length) request.carrierExtraServices = extra;
    return request;
  }

  private localOrderFor(scope: ResolvedShipScope, orderCode: unknown): ShipActionError | null {
    if (!scope.isEmployee) return null;
    const row = orderCode ? getByOrderCode(this.db(), String(orderCode)) : null;
    if (!row) return null; // the server enforces page ownership for orders made elsewhere
    if (!scope.accountIds.includes(row.account_id)) {
      return fail('PAGE_FORBIDDEN', tr('Page này không thuộc quyền của bạn'));
    }
    return null;
  }

  private async updateOrder(params: ShipParams, scope: ResolvedShipScope): Promise<any> {
    const orderCode = String(params.orderCode || '').trim();
    if (!orderCode) throw new Error(tr('Thiếu mã đơn để sửa'));
    const denied = this.localOrderFor(scope, orderCode);
    if (denied) return denied;
    const result = await this.api().updateOrder(orderCode, this.updateRequest(params.changes || params));
    const updated = this.applyOrder(this.db(), {
      appOrderId: result.order?.appOrderId,
      orderCode,
      status: result.order?.status,
      statusGroup: result.order?.statusGroup || statusGroupOf(result.order?.status),
      statusName: result.order?.statusName,
      carrierId: result.order?.carrierId,
      serviceId: result.order?.serviceId,
      carrierCode: result.order?.carrierCode,
      codAmount: result.order?.codAmount,
      fees: result.order?.fees,
      weight: result.order?.weight,
      updatedAt: result.order?.updatedAt,
    });
    return { order: updated ? toShipOrderView(updated) : result.order };
  }

  private async sendOrder(params: ShipParams, scope: ResolvedShipScope): Promise<any> {
    const orderCode = String(params.orderCode || '').trim();
    if (!orderCode) throw new Error(tr('Thiếu mã đơn để gửi hãng'));
    const denied = this.localOrderFor(scope, orderCode);
    if (denied) return denied;
    const result = await this.api().sendOrder(orderCode);
    const updated = this.applyOrder(this.db(), {
      appOrderId: result.order?.appOrderId,
      orderCode,
      status: result.order?.status,
      statusGroup: result.order?.statusGroup || statusGroupOf(result.order?.status),
      statusName: result.order?.statusName,
      carrierCode: result.order?.carrierCode,
      fees: result.order?.fees,
      updatedAt: result.order?.updatedAt,
    });
    if (updated) markSendResult(this.db(), updated.app_order_id, null);
    return { order: updated ? toShipOrderView(updated) : result.order };
  }

  private async cancelOrder(params: ShipParams, scope: ResolvedShipScope): Promise<any> {
    const orderCode = String(params.orderCode || '').trim();
    if (!orderCode) throw new Error(tr('Thiếu mã đơn để huỷ'));
    const denied = this.localOrderFor(scope, orderCode);
    if (denied) return denied;
    const result = await this.api().cancelOrder(orderCode, params.cancelReason);
    const updated = this.applyOrder(this.db(), {
      appOrderId: result.order?.appOrderId,
      orderCode,
      status: result.order?.status,
      statusGroup: result.order?.statusGroup || statusGroupOf(result.order?.status),
      statusName: result.order?.statusName,
      updatedAt: result.order?.updatedAt,
    });
    return { order: updated ? toShipOrderView(updated) : result.order, cancelResult: result.cancelResult || null };
  }

  private async deleteOrder(params: ShipParams, scope: ResolvedShipScope): Promise<any> {
    const orderCode = String(params.orderCode || '').trim();
    if (!orderCode) throw new Error(tr('Thiếu mã đơn để xoá'));
    const denied = this.localOrderFor(scope, orderCode);
    if (denied) return denied;
    const result = await this.api().deleteOrder(orderCode);
    const updated = this.applyOrder(this.db(), {
      appOrderId: result.order?.appOrderId,
      orderCode,
      status: result.order?.status,
      statusGroup: 'deleted',
      statusName: result.order?.statusName || 'Đã xoá',
      updatedAt: result.order?.updatedAt,
    });
    return { order: updated ? toShipOrderView(updated) : result.order, deleted: result.deleted !== false };
  }

  private async getOrder(params: ShipParams, scope: ResolvedShipScope): Promise<any> {
    const orderCode = String(params.orderCode || '').trim();
    if (!orderCode) throw new Error(tr('Thiếu mã đơn để tra cứu'));
    const denied = this.localOrderFor(scope, orderCode);
    if (denied) return denied;
    const result = await this.api().getOrder(orderCode);
    const updated = this.applyOrder(this.db(), {
      appOrderId: result.order?.appOrderId,
      orderCode,
      status: result.order?.status,
      statusGroup: result.order?.statusGroup || statusGroupOf(result.order?.status),
      statusName: result.order?.statusName,
      carrierId: result.order?.carrierId,
      serviceId: result.order?.serviceId,
      carrierCode: result.order?.carrierCode,
      codAmount: result.order?.codAmount,
      fees: result.order?.fees,
      updatedAt: result.order?.updatedAt,
    });
    if (updated) return { order: toShipOrderView(updated), refreshed: !!result.refreshed };
    const row = getByOrderCode(this.db(), orderCode);
    const pageId = row?.page_id || String(result.order?.pageId || '');
    const page = pageId ? this.service.findPageByPageId(pageId) : null;
    return {
      order: this.viewFromServer(
        result.order || {},
        row?.account_id || (pageId ? accountIdOfPage(pageId) : ''),
        pageId,
        row?.channel || page?.channel || 'zalo',
      ),
      refreshed: !!result.refreshed,
    };
  }

  private getLocalOrder(params: ShipParams, scope: ResolvedShipScope): any {
    const appOrderId = String(params.appOrderId || '').trim();
    if (!appOrderId) return { order: null };
    const row = getByAppOrderId(this.db(), appOrderId);
    if (!row) return { order: null };
    if (scope.isEmployee && !scope.accountIds.includes(row.account_id)) return { order: null };
    return { order: toShipOrderView(row) };
  }

  private scopePageIds(scope: ResolvedShipScope): string[] {
    return scope.isEmployee ? scope.allowedPageIds(this.service.getPages()) : [];
  }

  /**
   * Receiver of the newest order of one conversation on this machine (prefills the create-order form).
   * No network call: reads `shipping_orders` only.
   */
  private getLastReceiver(params: ShipParams, scope: ResolvedShipScope): any {
    const accountId = String(params.accountId || '').trim();
    if (!accountId) throw new Error(tr('Thiếu accountId để lấy địa chỉ người nhận'));
    const denied = this.checkAccount(scope, accountId);
    if (denied) return denied;
    const threadId = String(params.threadId || '').trim();
    if (!threadId) return { receiver: null };
    return { receiver: lastReceiverForThread(this.db(), accountId, threadId) };
  }

  /**
   * Orders created in one conversation on this machine ("Đơn của khách" in the quick panel, the count on its pin).
   * No network call: reads `shipping_orders` only. `limit` 0 returns just the total.
   */
  private listThreadOrders(params: ShipParams, scope: ResolvedShipScope): any {
    const accountId = String(params.accountId || '').trim();
    if (!accountId) throw new Error(tr('Thiếu accountId để xem đơn của khách'));
    const denied = this.checkAccount(scope, accountId);
    if (denied) return denied;
    const threadId = String(params.threadId || '').trim();
    if (!threadId) return { items: [], total: 0 };
    const asked = params.limit === undefined || params.limit === null ? 50 : Number(params.limit);
    const { rows, total } = listConversationOrders(this.db(), accountId, threadId, Number.isFinite(asked) ? asked : 50);
    return { items: rows.map(toShipOrderView), total };
  }

  private async listOrders(params: ShipParams, scope: ResolvedShipScope): Promise<any> {
    const pageIds = this.scopePageIds(scope);
    if (scope.isEmployee && !pageIds.length) {
      return { items: [], nextCursor: null, hasMore: false };
    }
    const q = String(params.q || '').trim();
    if (q && looksLikeLocalSearch(q)) {
      const rows = await searchLocal(this.db(), q, {
        pageIds: scope.isEmployee ? pageIds : params.pageId ? [String(params.pageId)] : null,
        accountIds: scope.isEmployee ? scope.accountIds : null,
        limit: params.limit || 50,
      });
      return { items: rows.map(toShipOrderView), nextCursor: null, hasMore: false, localSearch: true };
    }
    const query: Record<string, any> = {
      pageId: params.pageId,
      pageIds: params.pageIds,
      group: params.group,
      groups: params.groups,
      status: params.status,
      carrierId: params.carrierId,
      source: params.source,
      createdBy: params.createdBy,
      q,
      from: params.from,
      to: params.to,
      cursor: params.cursor,
      limit: params.limit,
    };
    if (scope.isEmployee) {
      if (params.pageId && !pageIds.includes(String(params.pageId))) {
        return fail('PAGE_FORBIDDEN', tr('Page này không thuộc quyền của bạn'));
      }
      if (!params.pageId) query.pageIds = pageIds;
    }
    const data = await this.api().listOrders(stripUndefined(query));
    const localByAppId = this.localViews((data.items || []).map((item: any) => item.appOrderId));
    const items = (data.items || []).map((item: any) => this.mergeServerItem(item, localByAppId));
    return { items, nextCursor: data.nextCursor ?? null, hasMore: !!data.hasMore };
  }

  private localViews(appOrderIds: unknown[]): Map<string, ShipOrderView> {
    const map = new Map<string, ShipOrderView>();
    for (const id of appOrderIds) {
      if (!id) continue;
      const row = getByAppOrderId(this.db(), String(id));
      if (row) map.set(row.app_order_id, toShipOrderView(row));
    }
    return map;
  }

  private mergeServerItem(item: any, local: Map<string, ShipOrderView>): ShipOrderView {
    const localView = item?.appOrderId ? local.get(String(item.appOrderId)) : undefined;
    const itemPageId = String(item.pageId || '');
    const page = itemPageId ? this.service.findPageByPageId(itemPageId) : null;
    const base = localView || serverOnlyView({
      appOrderId: String(item.appOrderId || ''),
      orderCode: item.orderCode ?? null,
      pageId: itemPageId,
      accountId: String(item.accountId || (itemPageId ? accountIdOfPage(itemPageId) : '')),
      channel: item.channel || page?.channel || 'zalo',
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    });
    return {
      ...base,
      orderCode: item.orderCode ?? base.orderCode,
      status: item.status ?? base.status,
      statusGroup: item.statusGroup || base.statusGroup,
      statusName: item.statusName ?? base.statusName,
      carrierId: item.carrierId ?? base.carrierId,
      serviceId: item.serviceId ?? base.serviceId,
      carrierCode: item.carrierCode ?? base.carrierCode,
      codAmount: item.codAmount !== undefined ? Number(item.codAmount) : base.codAmount,
      fees: item.fees || base.fees,
      pageId: String(item.pageId || base.pageId),
      updatedAt: item.updatedAt || base.updatedAt,
    };
  }

  private async getOrdersSummary(params: ShipParams, scope: ResolvedShipScope): Promise<any> {
    const pageIds = this.scopePageIds(scope);
    if (scope.isEmployee && !pageIds.length) {
      return { byGroup: {}, total: 0, sendFailed: 0 };
    }
    const query: Record<string, any> = { pageId: params.pageId };
    if (scope.isEmployee) {
      if (params.pageId && !pageIds.includes(String(params.pageId))) {
        return fail('PAGE_FORBIDDEN', tr('Page này không thuộc quyền của bạn'));
      }
      if (!params.pageId) query.pageIds = pageIds;
    }
    const data = await this.api().getOrdersSummary(stripUndefined(query));
    const sendFailed = countSendFailed(this.db(), scope.isEmployee ? pageIds : params.pageId ? [String(params.pageId)] : null);
    return { byGroup: data.byGroup || {}, total: Number(data.total || 0), sendFailed };
  }

  private async getStats(params: ShipParams, scope: ResolvedShipScope): Promise<any> {
    const pageIds = this.scopePageIds(scope);
    if (scope.isEmployee && !pageIds.length) {
      return { from: params.from, to: params.to, totals: {}, days: [], pages: [], carriers: [], cod: { total: 0, days: [] } };
    }
    const query: Record<string, any> = { from: params.from, to: params.to, pageId: params.pageId };
    if (scope.isEmployee) {
      if (params.pageId && !pageIds.includes(String(params.pageId))) {
        return fail('PAGE_FORBIDDEN', tr('Page này không thuộc quyền của bạn'));
      }
      if (!params.pageId) query.pageIds = pageIds;
    }
    const stats = await this.api().getStats(stripUndefined(query));
    const cod = await this.codStats(String(params.from || ''), String(params.to || ''), scope, params.pageId);
    return { ...stats, cod };
  }

  /** COD collected per day, summed on this machine from delivered orders (cached 5 minutes). */
  private async codStats(
    from: string,
    to: string,
    scope: ResolvedShipScope,
    pageId?: string,
  ): Promise<{ total: number; days: Array<{ day: string; amount: number }> }> {
    const pageIds = scope.isEmployee ? this.scopePageIds(scope) : pageId ? [pageId] : [];
    const key = `${from}|${to}|${pageIds.join(',')}`;
    const cached = this.codCache.get(key);
    if (cached && Date.now() - cached.at < 5 * 60_000) return cached.value;

    const byDay = new Map<string, number>();
    let total = 0;
    let cursor: number | null | undefined = undefined;
    for (let page = 0; page < 50; page++) {
      let result: { items: any[]; nextCursor?: number | null; hasMore?: boolean };
      try {
        result = await this.api().listOrders(stripUndefined({
          groups: 'delivered', from, to, limit: 200, cursor,
          pageIds: pageIds.length ? pageIds : undefined,
        }));
      } catch {
        break;
      }
      for (const item of result.items || []) {
        const amount = Number(item.codAmount || 0);
        const day = localDay(String(item.createdAt || item.updatedAt || ''));
        if (!day) continue;
        total += amount;
        byDay.set(day, (byDay.get(day) || 0) + amount);
      }
      if (!result.hasMore) break;
      cursor = result.nextCursor;
      if (cursor === null || cursor === undefined) break;
    }
    const value = {
      total,
      days: [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([day, amount]) => ({ day, amount })),
    };
    this.codCache.set(key, { at: Date.now(), value });
    return value;
  }

  private async listTickets(params: ShipParams, scope: ResolvedShipScope): Promise<any> {
    const query: Record<string, any> = { orderCode: params.orderCode };
    if (scope.isEmployee) {
      const pageIds = this.scopePageIds(scope);
      if (!pageIds.length) return { items: [] };
      query.pageIds = pageIds;
    }
    const data = await this.api().listTickets(stripUndefined(query));
    return { items: data.items || [] };
  }

  private async createTicket(params: ShipParams, scope: ResolvedShipScope): Promise<any> {
    const orderCode = String(params.orderCode || '').trim();
    if (!orderCode) throw new Error(tr('Thiếu mã đơn để tạo khiếu nại'));
    const denied = this.localOrderFor(scope, orderCode);
    if (denied) return denied;
    const images: Array<{ name?: string; mime?: string; dataBase64?: string }> = Array.isArray(params.images) ? params.images : [];
    if (images.length > MAX_TICKET_IMAGES) return fail('TOO_MANY_IMAGES');
    const urls: string[] = [];
    for (const image of images) {
      if (!image?.dataBase64) continue;
      const bytes = Buffer.from(image.dataBase64, 'base64');
      if (bytes.length > MAX_TICKET_IMAGE_BYTES) return fail('IMAGE_TOO_LARGE');
      const uploaded = await this.api().uploadTicketImage(bytes, image.mime || 'image/jpeg');
      urls.push(uploaded.url);
    }
    const ticket = await this.api().createTicket(stripUndefined({
      orderCode,
      reason: Number(params.reason),
      content: params.content,
      imageUrls: urls.length ? urls : undefined,
    }));
    return { ticket };
  }

  private markNotifiedAction(params: ShipParams, scope: ResolvedShipScope): any {
    const appOrderId = String(params.appOrderId || '').trim();
    if (!appOrderId) throw new Error(tr('Thiếu appOrderId để đánh dấu đã báo khách'));
    const row = getByAppOrderId(this.db(), appOrderId);
    if (!row) return fail('ORDER_NOT_FOUND', tr('Không tìm thấy đơn trên máy này'));
    if (scope.isEmployee && !scope.accountIds.includes(row.account_id)) {
      return fail('PAGE_FORBIDDEN', tr('Page này không thuộc quyền của bạn'));
    }
    const updated = markNotified(this.db(), appOrderId, String(params.group || ''), params.by === 'auto' ? 'auto' : 'manual');
    if (!updated) return fail('ORDER_NOT_FOUND', tr('Không tìm thấy đơn trên máy này'));
    const view = toShipOrderView(updated);
    this.service.emitLocalChange({
      kind: 'local',
      accountId: view.accountId,
      pageId: view.pageId,
      appOrderId,
      orderCode: view.orderCode || undefined,
      order: view,
    });
    return { order: view };
  }

  // ─── Hoả tốc locations ─────────────────────────────────────────────────────

  /**
   * Location the customer sent in a conversation during the last CHAT_LOCATION_DAYS, newest first: a Zalo / Telegram /
   * WhatsApp pin, a map link or coordinates in their messages. Short links are followed (at most CHAT_LOCATION_LINKS).
   */
  private async findChatLocation(params: ShipParams, scope: ResolvedShipScope): Promise<any> {
    const accountId = String(params.accountId || '').trim();
    if (!accountId) throw new Error(tr('Thiếu accountId để tìm vị trí khách gửi'));
    const denied = this.checkAccount(scope, accountId);
    if (denied) return denied;
    const threadId = String(params.threadId || '').trim();
    if (!threadId) return { location: null };
    const since = Date.now() - CHAT_LOCATION_DAYS * 24 * 60 * 60 * 1000;
    const types = [...LOCATION_MSG_TYPES];
    const db = this.db();
    const read = (db.queryAsync ?? db.query).bind(db) as typeof db.query;
    const rows = await read<{
      msg_id: string; msg_type: string | null; content: string | null; attachments: string | null; timestamp: number;
    }>(
      `SELECT msg_id, msg_type, content, attachments, timestamp FROM messages
       WHERE owner_zalo_id = ? AND thread_id = ? AND is_sent = 0 AND timestamp >= ?
         AND (msg_type IN (${types.map(() => '?').join(', ')})
           OR content LIKE '%maps%' OR content LIKE '%goo.gl%' OR content LIKE '%g.page%' OR content LIKE '%°%'
           OR content GLOB '*[0-9].[0-9][0-9][0-9][0-9]*')
       ORDER BY timestamp DESC LIMIT ${CHAT_LOCATION_ROWS}`,
      [accountId, threadId, since, ...types],
    );
    let links = 0;
    for (const row of rows) {
      const found = locationOfMessage(row);
      if (!found) continue;
      const base = { msgId: String(row.msg_id), at: Number(row.timestamp) || null };
      if (found.kind === 'point') {
        return {
          location: {
            ...found.point, label: found.label ?? null, via: found.via, approximate: !!found.approximate, ...base,
          },
        };
      }
      if (links >= CHAT_LOCATION_LINKS) continue;
      links += 1;
      const resolved = await resolveMapsLink(found.url);
      if (resolved.ok) {
        return {
          location: {
            ...resolved.point,
            label: found.label || resolved.name || null,
            via: 'link',
            approximate: !!resolved.approximate,
            ...base,
          },
        };
      }
    }
    return { location: null };
  }

  /** Address to coordinates with the shop's own Google key (Ship Nhanh settings, Google Geocoding API). */
  private async geocodeAddress(params: ShipParams): Promise<any> {
    const saved = this.service.getLocationSettings?.();
    if (!saved || saved.method !== 'google' || !saved.googleKey) {
      return fail('GEOCODE_OFF', tr('Chưa bật tìm toạ độ bằng Google trong Cài đặt Ship Nhanh.'));
    }
    const address = String(params.address || '').trim();
    if (!address) throw new Error(tr('Thiếu địa chỉ để tìm toạ độ'));
    const result = await geocodeWithGoogle(address, saved.googleKey);
    if (!result.ok) return geocodeFailure(result as Extract<GeocodeResult, { ok: false }>);
    return { point: result.point, approximate: result.approximate, formattedAddress: result.formattedAddress ?? null };
  }

  private locationSettingsView(withHint: boolean): { settings: ShipLocationSettingsView } {
    const saved = this.service.getLocationSettings?.() ?? { method: 'free' as ShipLocationMethod, googleKey: '' };
    return {
      settings: {
        method: saved.method === 'google' ? 'google' : 'free',
        googleConfigured: !!saved.googleKey,
        googleKeyHint: withHint && saved.googleKey ? saved.googleKey.slice(-4) : null,
      },
    };
  }

  private getLocationSettings(scope: ResolvedShipScope): { settings: ShipLocationSettingsView } {
    return this.locationSettingsView(!scope.isEmployee);
  }

  /**
   * Boss machine only. A new key is checked with one Google request before it is saved; `googleApiKey: null` removes
   * it (and turns Google off); `test` re-checks the saved key.
   */
  private async saveLocationSettings(params: ShipParams): Promise<any> {
    if (!this.service.saveLocationSettings || !this.service.getLocationSettings) return fail('NHANH_UNAVAILABLE');
    const current = this.service.getLocationSettings();
    let method: ShipLocationMethod | undefined = params.method === 'google' || params.method === 'free' ? params.method : undefined;
    let googleApiKey: string | null | undefined;
    if (params.googleApiKey === null) {
      googleApiKey = null;
      method = 'free';
    } else if (typeof params.googleApiKey === 'string' && params.googleApiKey.trim()) {
      const key = params.googleApiKey.trim();
      if (!looksLikeGoogleApiKey(key)) {
        return fail('GEOCODE_KEY_FORMAT', tr('Key Google bắt đầu bằng AIza và dài 39 ký tự. Kiểm tra lại.'));
      }
      googleApiKey = key;
    }
    const keyToTest = googleApiKey || (params.test ? current.googleKey : '');
    if (keyToTest) {
      const check = await geocodeWithGoogle(GEOCODE_TEST_ADDRESS, keyToTest, { noCache: true });
      if (!check.ok) return geocodeFailure(check as Extract<GeocodeResult, { ok: false }>);
    }
    const nextKey = googleApiKey === undefined ? current.googleKey : googleApiKey || '';
    if (method === 'google' && !nextKey) {
      return fail('GEOCODE_KEY_REQUIRED', tr('Nhập key Google trước khi chọn cách này.'));
    }
    if (method !== undefined || googleApiKey !== undefined) this.service.saveLocationSettings({ method, googleApiKey });
    return { ...this.locationSettingsView(true), tested: !!keyToTest };
  }
}

export default NhanhShipAdapter;
