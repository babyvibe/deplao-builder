/**
 * Nhanh Ship (TH-01) shared constants. Used by the main process, the renderer and tests.
 * The app never holds a Nhanh token: each machine holds an x-ship-key issued by the Deplao server.
 */
import { tr } from '../../i18n';

/** Integration type; also the virtual id used by the quick-integration panel / pin before a row exists. */
export const NHANH_SHIP_TYPE = 'nhanhship';

/** Quick panel action ids that are pinned to the composer toolbar by default. */
export const SHIP_CREATE_ORDER_ACTION = 'createOrder';
export const SHIP_CUSTOMER_ORDERS_ACTION = 'customerOrders';

export const NHANH_SHIP_API_BASE = 'https://deplaoapp.com/api/nhanh-ship';
export const NHANH_SHIP_LIVE_URL = 'wss://deplaoapp.com/api/nhanh-ship/live';

/** Same value as SECRET_KEY in src/ui/lib/crm/backendService.ts (the public app key, already shipped in the app). */
export const DEPLAO_PUBLIC_API_KEY = 'fb7457b7a39bdc9e742f08b657a8059a5e6a8fda6e32bfe0bfecf37eadf519eb';

export const SHIP_ORDER_MSG_TYPE = 'deplao.ship_order';
export const SHIP_CARD_MSG_PREFIX = 'dplship_';

/** Nhanh Ship website: sign-up, settings, reconciliation, "open on Nhanh", support. */
export const NHANH_SHIP_WEB = 'https://ship.nhanh.vn';

/** `serviceType` sent to shipment/rate: 5 = instant, 10 = fast, 15 = normal. */
export const SERVICE_TYPES = { instant: 5, fast: 10, normal: 15 } as const;

/** Carriers allowed for instant delivery (serviceType 5): exactly one, COD = 0, receiver coordinates required. */
export const INSTANT_CARRIERS: readonly number[] = [18, 31, 37];

/**
 * Carriers of the "Về Ship Nhanh" block in the quick panel: `key` names the logo file
 * (src/assets/integrations/nhanhship/carriers/<key>.png), `name` is the alt text. Names stay plain text.
 */
export const SHIP_INTRO_CARRIERS = {
  standard: [
    { key: 'spx-express', name: 'SPX Express' },
    { key: 'ghn', name: 'GHN' },
    { key: 'jt-express', name: 'J&T Express' },
    { key: 'viettel-post', name: 'Viettel Post' },
    { key: 'vietnam-post', name: 'Vietnam Post' },
    { key: 'best-express', name: 'BEST Express' },
    { key: 'ninja-van', name: 'Ninja Van' },
  ],
  instant: [
    { key: 'ahamove', name: 'AhaMove' },
    { key: 'grab-express', name: 'Grab Express' },
    { key: 'xanh-sm', name: 'Xanh SM' },
  ],
} as const;

/** Ticket reasons accepted by POST /tickets. */
export const TICKET_REASONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 6, label: tr('Lý do khác') },
  { value: 7, label: tr('Thanh toán COD') },
  { value: 8, label: tr('Báo hoàn') },
  { value: 9, label: tr('Phát lại') },
  { value: 10, label: tr('Miễn giảm cước / bồi thường') },
  { value: 33, label: tr('Lưu kho bưu cục') },
  { value: 34, label: tr('Cập nhật trạng thái') },
  { value: 35, label: tr('Báo huỷ') },
  { value: 37, label: tr('Báo thu gom') },
  { value: 38, label: tr('Giao một phần') },
  { value: 39, label: tr('Đổi người nhận') },
  { value: 40, label: tr('Đổi tiền COD') },
];

/** Ticket images: at most 5, 20 MB each. */
export const MAX_TICKET_IMAGES = 5;
export const MAX_TICKET_IMAGE_BYTES = 20 * 1024 * 1024;

/** Timeout of one Deplao server call. */
export const NHANH_SHIP_HTTP_TIMEOUT_MS = 30_000;
