/**
 * Default "Báo khách" messages per status group.
 * Keywords are fixed identifiers (not translated): the default text is built with tr() interpolation so a
 * translation never rewrites the keyword. {Dự kiến giao} and {Link tra cứu} are reserved and not offered in the
 * keyword picker: an order stores no expected delivery date and there is no public tracking link yet, so a template
 * that still contains one gets an empty value.
 */
import { tr } from '../../i18n';

export const SHIP_TEMPLATE_VARS = Object.freeze({
  customerName: '{Tên khách}',
  orderCode: '{Mã vận đơn}',
  carrierName: '{Hãng}',
  carrierCode: '{Mã hãng}',
  codAmount: '{Thu hộ}',
  shipFee: '{Phí ship}',
  pageName: '{Tên page}',
  productName: '{Sản phẩm}',
  reason: '{Lý do}',
  expectedDelivery: '{Dự kiến giao}',
  trackingLink: '{Link tra cứu}',
});

/** Keywords the editor offers: every keyword that has data (the reserved ones above are left out). */
export const SHIP_TEMPLATE_KEYWORDS: readonly string[] = Object.freeze(
  Object.values(SHIP_TEMPLATE_VARS).filter(
    (keyword) => keyword !== SHIP_TEMPLATE_VARS.expectedDelivery && keyword !== SHIP_TEMPLATE_VARS.trackingLink,
  ),
);

/** Groups that have a default customer message. */
export const SHIP_TEMPLATE_GROUPS: readonly string[] = [
  'pending_pickup',
  'in_transit',
  'delivered',
  'failed',
  'returning',
  'cancelled',
];

/**
 * Auto-send switches stored next to the templates in the same `Record<string, string>` (`page.notifyCustomer`):
 * `_enabled` = '1' turns automated care on for the page, `_auto:<group>` = '1' turns it on for one status group.
 * A missing key means off. Later stages read these keys to decide whether a notice is sent and when.
 */
export const SHIP_NOTIFY_MASTER_KEY = '_enabled';
export const SHIP_NOTIFY_GROUP_PREFIX = '_auto:';

/** Key of one status group switch, e.g. `_auto:delivered`. */
export function shipNotifyGroupKey(group: string): string {
  return `${SHIP_NOTIFY_GROUP_PREFIX}${group}`;
}

export interface ShipNotifySwitches {
  master: boolean;
  /** One entry per group of SHIP_TEMPLATE_GROUPS; false when the page never saved the switch. */
  groups: Record<string, boolean>;
}

/** Reads the switches of a page's `notifyCustomer`; the templates themselves are left alone. */
export function shipNotifySwitches(notifyCustomer?: Record<string, string> | null): ShipNotifySwitches {
  const source = notifyCustomer || {};
  const groups: Record<string, boolean> = {};
  for (const group of SHIP_TEMPLATE_GROUPS) groups[group] = source[shipNotifyGroupKey(group)] === '1';
  return { master: source[SHIP_NOTIFY_MASTER_KEY] === '1', groups };
}

const NAME = SHIP_TEMPLATE_VARS.customerName;
const CODE = SHIP_TEMPLATE_VARS.orderCode;

export const DEFAULT_SHIP_TEMPLATES: Readonly<Record<string, string>> = Object.freeze({
  pending_pickup: tr('Chào {{name}}, đơn {{code}} của bạn đang được đóng gói và chờ hãng đến lấy.', { name: NAME, code: CODE }),
  in_transit: tr('Chào {{name}}, đơn {{code}} của bạn đang được giao.', { name: NAME, code: CODE }),
  delivered: tr('Chào {{name}}, đơn {{code}} đã giao thành công. Cảm ơn bạn đã mua hàng.', { name: NAME, code: CODE }),
  failed: tr('Chào {{name}}, đơn {{code}} giao chưa thành công. Shop sẽ liên hệ lại với bạn.', { name: NAME, code: CODE }),
  returning: tr('Chào {{name}}, đơn {{code}} đang được hoàn về shop.', { name: NAME, code: CODE }),
  cancelled: tr('Chào {{name}}, đơn {{code}} đã huỷ.', { name: NAME, code: CODE }),
});

/**
 * Fills the keywords of a template. Missing data leaves an empty string; extra whitespace is collapsed so the
 * message never starts with stray spaces.
 */
export function fillShipTemplate(template: string | null | undefined, vars?: Record<string, unknown> | null): string {
  const source = String(template ?? '');
  const values = vars || {};
  const filled = source.replace(/\{([^{}]+)\}/g, (_match, rawKey: string) => {
    const key = rawKey.trim();
    // Callers key the values either by the bare name or by SHIP_TEMPLATE_VARS (with braces).
    const value = key in values ? values[key] : values[`{${key}}`];
    if (value === undefined || value === null) return '';
    return String(value);
  });
  return filled
    .replace(/[ \t]+/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join('\n')
    .trim();
}

/** The page's own template for the group when set, otherwise the default; groups without one → null. */
export function templateFor(group: string, notifyCustomer?: Record<string, string> | null): string | null {
  const custom = notifyCustomer?.[group];
  if (typeof custom === 'string' && custom.trim()) return custom;
  return DEFAULT_SHIP_TEMPLATES[group] ?? null;
}
