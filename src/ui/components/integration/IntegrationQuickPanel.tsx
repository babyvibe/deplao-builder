/**
 * IntegrationQuickPanel - side panel for quick integration actions
 * Shown on the right of the chat window (like the ConversationInfo panel).
 * Lets you look up orders, products, shipping, create orders... directly while chatting.
 * If not configured → shows a guide + a button to go to the Integrations page.
 */

import React, { useCallback, useEffect, useState } from 'react';
import DataAccessor from '@/lib/data/DataAccessor';
import ipc from '@/lib/ipc';
import { Spinner } from '@/components/common/PageLoading';
import { useAppStore } from '@/store/app/appStore';
import POSOrderPanel from './pos/POSOrderPanel';
import PanelBackButton from './PanelBackButton';
import NumberInput from '@/components/ui/number-input';
import { IS_DEV_BUILD } from "../../../configs/app/BuildConfig";
import { AlertIcon, ChartIcon, ClipboardListIcon, CloseIcon, CreditCardIcon, DollarIcon, EditIcon, FileTextIcon, GlobeIcon, LightningIcon, LinkIcon, MapPinIcon, PackageIcon, PinIcon, PluginIcon, SearchIcon, SettingsIcon, ShoppingCartIcon, StarIcon, StoreIcon, TagIcon, TargetIcon, TruckIcon, TruckPlusIcon, UserIcon , CheckIcon } from '@/components/common/icons';
import { BrandLogo } from '@/components/common/brand/BrandLogo';
import { integrationBrand } from '@/components/common/brand/brandLogos';
import { tr, trc, appLocale } from '../../../shared/i18n';
import { nhanhOrderStatus } from '../../../shared/integrations/pos/nhanhOrderStatus';
import type { OrderStage } from '../../../shared/integrations/pos/orderStage';
import { PIN_ICON_IDS, renderPinIcon } from './pinIcons';
import { trx } from '@/lib/i18n/trx';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useChatStore } from '@/store/chat/chatStore';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import { shipCall, type ShipCallError } from '@/lib/integrations/nhanhship/api';
import { pageIdOf } from '../../../shared/integrations/nhanhship/ids';
import ConnectPanel from './nhanhship/connect/ConnectPanel';
import OrderForm from './nhanhship/create/OrderForm';
import ShipNhanhIntro from './nhanhship/common/ShipNhanhIntro';
import CustomerOrdersList from './nhanhship/customer/CustomerOrdersList';
import { SHIP_CUSTOMER_ORDERS_ACTION, ShipOrdersCountBadge } from './nhanhship/customer/ShipOrdersCount';
import { useShipThreadOrders } from '@/hooks/integrations/useShipThreadOrders';
import { INTEGRATION_PANEL_WIDTH_KEY, usePanelResize } from '@/hooks/layout/usePanelResize';
import { Button, Select, Input } from '@/components/ui';
import { Notice } from '@/components/settings/settingsUi';
import { useOverlayMotion } from '@/components/ui/dialog';
import { markFeatureSeen, useFeatureSeen } from '@/lib/app/settingsSeenTabs';

// ─── PinIconPicker ───────────────────────────────────────────────────────────
function PinIconPicker({ onSelect, onClose }: { onSelect: (icon: string) => void; onClose: () => void }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const motionRef = useOverlayMotion('popover', ref);
  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    setTimeout(() => document.addEventListener('mousedown', h), 0);
    return () => document.removeEventListener('mousedown', h);
  }, [onClose]);
  return (
    <div ref={motionRef} className="absolute right-0 top-full mt-1 origin-top-right bg-card border border-input rounded-xl shadow-2xl z-50 p-3 w-72" onClick={e => e.stopPropagation()}>
      <p className="text-[0.6875rem] text-muted-foreground mb-2 font-medium flex items-center gap-1">{trx('<0/> Chọn icon cho nut ghim:', { 0: <PinIcon className="w-3 h-3" /> })}</p>
      <div className="grid grid-cols-6 gap-1">
        {PIN_ICON_IDS.map(id => (
          <button key={id} onClick={() => onSelect(id)}
            className="w-9 h-9 flex items-center justify-center text-sm rounded-lg hover:bg-muted transition-colors press-sm">
            {renderPinIcon(id)}
          </button>
        ))}
      </div>
    </div>
  );
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface SavedIntegration {
  id: string;
  type: string;
  name: string;
  enabled: boolean;
  connectedAt?: number;
}

interface ActionField {
  key: string;
  label: string;
  placeholder?: string;
  type?: 'text' | 'number' | 'select';
  options?: { value: string; label: string }[];
  optional?: boolean;
}

interface QuickActionDef {
  action: string;
  label: string;
  desc: string;
  fields: ActionField[];
}

// ─── Action definitions per integration type ─────────────────────────────────

const TYPE_META: Record<string, { icon: React.ReactNode; color: string; name: string }> = {
  kiotviet: { icon: <ShoppingCartIcon className="w-4 h-4" />, color: 'bg-orange-600 text-white', name: 'KiotViet' },
  haravan:  { icon: <StoreIcon className="w-4 h-4" />, color: 'bg-indigo-600 text-white', name: 'Haravan' },
  sapo:     { icon: <ShoppingCartIcon className="w-4 h-4" />, color: 'bg-emerald-600 text-white', name: 'Sapo' },
  nhanh:    { icon: <LightningIcon className="w-4 h-4" />, color: 'bg-yellow-700 text-white', name: 'Nhanh.vn' },
  pancake:  { icon: <PackageIcon className="w-4 h-4" />, color: 'bg-amber-600 text-white', name: 'Pancake POS' },
  casso:    { icon: <CreditCardIcon className="w-4 h-4" />, color: 'bg-green-600 text-white', name: 'Casso' },
  sepay:    { icon: <DollarIcon className="w-4 h-4" />, color: 'bg-teal-600 text-white', name: 'SePay' },
};

// ─── Action icon SVG mapping ──────────────────────────────────────────────────
const ACTION_ICONS: Record<string, React.ReactNode> = {
  lookupCustomer: <UserIcon className="w-4 h-4" />,
  lookupOrder: <ClipboardListIcon className="w-4 h-4" />,
  lookupProduct: <SearchIcon className="w-4 h-4" />,
  createOrder: <EditIcon className="w-4 h-4" />,
  center: <TruckIcon className="w-4 h-4" />,
  getTransactions: <CreditCardIcon className="w-4 h-4" />,
  getProducts: <PackageIcon className="w-4 h-4" />,
};

/** Ship Nhanh is always the first column of the quick panel, with or without a saved integration row. */
export const NHANH_SHIP_QUICK_ID = 'nhanhship';

const NHANH_SHIP_INTEGRATION: SavedIntegration = {
  id: NHANH_SHIP_QUICK_ID,
  type: 'nhanhship',
  name: 'Ship Nhanh',
  enabled: true,
};

const NHANH_SHIP_ACTIONS: QuickActionDef[] = [
  {
    action: 'createOrder', label: tr('Tạo vận đơn'),
    desc: tr('Tạo đơn qua nhiều hãng, xem phí ngay'), fields: [],
  },
  {
    action: SHIP_CUSTOMER_ORDERS_ACTION, label: tr('Đơn của khách'),
    desc: tr('Các đơn đã tạo trong hội thoại này'), fields: [],
  },
  {
    action: 'center', label: tr('Trung tâm Ship Nhanh'),
    desc: tr('Tổng quan, vận đơn, tra cước, khiếu nại'), fields: [],
  },
];

/** Ship Nhanh cards: "Tạo vận đơn" is a truck with a plus (the POS "Tạo đơn" keeps the pencil). */
const SHIP_ACTION_ICONS: Record<string, React.ReactNode> = {
  createOrder: <TruckPlusIcon className="w-4 h-4" />,
  [SHIP_CUSTOMER_ORDERS_ACTION]: <ClipboardListIcon className="w-4 h-4" />,
};

const ACTIONS_BY_TYPE: Record<string, QuickActionDef[]> = {
  kiotviet: [
    {
      action: 'lookupCustomer', label: tr('Tra cứu khách hàng'),
      desc: tr('Tìm thông tin khách hàng theo SĐT'),
      fields: [{ key: 'phone', label: tr('Số điện thoại'), placeholder: '0901234567' }],
    },
    {
      action: 'lookupOrder', label: tr('Tra cứu đơn hàng'),
      desc: tr('Tìm đơn hàng theo mã hoặc SĐT'),
      fields: [
        { key: 'phone', label: tr('SĐT khách hàng'), placeholder: '0901234567', optional: true },
        { key: 'orderId', label: tr('Mã đơn hàng'), placeholder: '123456', optional: true },
      ],
    },
    {
      action: 'lookupProduct', label: tr('Tìm sản phẩm'),
      desc: tr('Tìm sản phẩm theo tên hoặc mã SKU'),
      fields: [
        { key: 'keyword', label: tr('Tên hoặc mã SKU'), placeholder: tr('Áo thun...') },
      ],
    },
    {
      action: 'createOrder', label: tr('Tạo đơn hàng'),
      desc: tr('Tạo đơn hàng mới trong KiotViet'),
      fields: [],
    },
  ],
  haravan: [
    { action: 'lookupCustomer', label: tr('Tra cứu khách hàng'), desc: tr('Tìm theo SĐT'),
      fields: [{ key: 'phone', label: tr('Số điện thoại'), placeholder: '0901234567' }] },
    { action: 'lookupOrder', label: tr('Tra cứu đơn hàng'), desc: tr('Tìm theo SĐT hoặc mã đơn'),
      fields: [
        { key: 'phone', label: tr('SĐT'), placeholder: '0901234567', optional: true },
        { key: 'orderId', label: tr('Mã đơn'), placeholder: tr('ID đơn'), optional: true },
      ] },
    { action: 'lookupProduct', label: tr('Tìm sản phẩm'), desc: tr('Tìm theo tên'),
      fields: [{ key: 'keyword', label: tr('Tên sản phẩm'), placeholder: tr('Áo...') }] },
    { action: 'createOrder', label: tr('Tạo đơn hàng'), desc: tr('Tạo đơn hàng mới trong Haravan'),
      fields: [] },
  ],
  sapo: [
    { action: 'lookupCustomer', label: tr('Tra cứu khách hàng'), desc: tr('Tìm theo SĐT'),
      fields: [{ key: 'phone', label: tr('Số điện thoại'), placeholder: '0901234567' }] },
    { action: 'lookupOrder', label: tr('Tra cứu đơn hàng'), desc: tr('Tìm theo SĐT hoặc mã đơn'),
      fields: [
        { key: 'phone', label: tr('SĐT'), placeholder: '0901234567', optional: true },
        { key: 'orderId', label: tr('Mã đơn'), placeholder: tr('ID đơn'), optional: true },
      ] },
    { action: 'lookupProduct', label: tr('Tìm sản phẩm'), desc: tr('Tìm theo tên'),
      fields: [{ key: 'keyword', label: tr('Tên sản phẩm'), placeholder: tr('Áo...') }] },
    { action: 'createOrder', label: tr('Tạo đơn hàng'), desc: tr('Tạo đơn hàng mới trong Sapo'),
      fields: [] },
  ],
  nhanh: [
    { action: 'lookupCustomer', label: tr('Tra cứu khách hàng'), desc: tr('Tìm theo SĐT'),
      fields: [{ key: 'phone', label: tr('Số điện thoại'), placeholder: '0901234567' }] },
    { action: 'lookupOrder', label: tr('Tra cứu đơn hàng'), desc: tr('Tìm theo SĐT hoặc mã đơn'),
      fields: [
        { key: 'phone', label: tr('SĐT'), placeholder: '0901234567', optional: true },
        { key: 'orderId', label: tr('Mã đơn'), placeholder: tr('ID đơn'), optional: true },
      ] },
    { action: 'lookupProduct', label: tr('Tìm sản phẩm'), desc: tr('Tìm theo tên hoặc mã'),
      fields: [
        { key: 'keyword', label: tr('Tên sản phẩm'), placeholder: tr('Sản phẩm...'), optional: true },
        { key: 'code', label: tr('Mã sản phẩm'), placeholder: 'SP001', optional: true },
      ] },
    { action: 'createOrder', label: tr('Tạo đơn hàng'), desc: tr('Tạo đơn hàng mới trong Nhanh.vn'),
      fields: [] },
  ],
  pancake: [
    { action: 'lookupCustomer', label: tr('Tra cứu khách hàng'), desc: tr('Tìm theo SĐT'),
      fields: [{ key: 'phone', label: tr('Số điện thoại'), placeholder: '0901234567' }] },
    { action: 'lookupOrder', label: tr('Tra cứu đơn hàng'), desc: tr('Tìm theo SĐT hoặc mã đơn'),
      fields: [
        { key: 'phone', label: tr('SĐT'), placeholder: '0901234567', optional: true },
        { key: 'orderId', label: tr('Mã đơn'), placeholder: tr('ID đơn'), optional: true },
      ] },
    { action: 'lookupProduct', label: tr('Tìm sản phẩm'), desc: tr('Tìm theo tên hoặc mã'),
      fields: [
        { key: 'keyword', label: tr('Từ khoá sản phẩm'), placeholder: tr('Sản phẩm...'), optional: true },
        { key: 'code', label: tr('Mã sản phẩm'), placeholder: 'SP001', optional: true },
      ] },
    { action: 'createOrder', label: tr('Tạo đơn hàng'), desc: tr('Tạo đơn hàng mới trong Pancake'),
      fields: [] },
  ],
  casso: [
    { action: 'getTransactions', label: tr('Lịch sử giao dịch'), desc: tr('Lấy giao dịch gần nhất'),
      fields: [{ key: 'pageSize', label: tr('Số giao dịch'), placeholder: '10', type: 'number' }] },
  ],
  sepay: [
    { action: 'getTransactions', label: tr('Lịch sử giao dịch'), desc: tr('Lấy giao dịch gần nhất'),
      fields: [{ key: 'limit', label: tr('Số giao dịch'), placeholder: '10', type: 'number' }] },
  ],
};

// ─── DEV MODE - Fake data for UI testing ──────────────────────────────────────

const DEV_MODE = IS_DEV_BUILD && false; // ← Change to false when deploying
const DEV_DEBUG = IS_DEV_BUILD;
const DEFAULT_PAGE_SIZE = 10;
const PAGED_ACTIONS = new Set(['lookupCustomer', 'lookupOrder', 'lookupProduct', 'getProducts']);

function safeJson(v: any): string {
  try { return JSON.stringify(v, null, 2); } catch { return String(v ?? ''); }
}

const FAKE_INTEGRATIONS: SavedIntegration[] = [
  { id: 'fake-kiotviet', type: 'kiotviet', name: 'KiotViet Shop', enabled: true, connectedAt: Date.now() - 86400000 },
  { id: 'fake-haravan',  type: 'haravan',  name: 'Haravan Store', enabled: true, connectedAt: Date.now() - 172800000 },
  { id: 'fake-sapo',     type: 'sapo',     name: 'Sapo POS',     enabled: true, connectedAt: Date.now() - 259200000 },
  { id: 'fake-casso',    type: 'casso',    name: 'Casso Bank',   enabled: true, connectedAt: Date.now() - 518400000 },
  { id: 'fake-sepay',    type: 'sepay',    name: 'SePay QR',     enabled: true, connectedAt: Date.now() - 604800000 },
  { id: 'fake-nhanh',    type: 'nhanh',    name: 'Nhanh.vn',     enabled: true, connectedAt: Date.now() - 777600000 },
  { id: 'fake-pancake',  type: 'pancake',  name: 'Pancake POS',  enabled: true, connectedAt: Date.now() - 850000000 },
];

const FAKE_RESULTS: Record<string, Record<string, any>> = {
  lookupCustomer: {
    customers: [
      { id: 10234, name: 'Nguyễn Văn An', contactNumber: '0901234567', email: 'an.nguyen@gmail.com', orderCount: 15, address: '123 Lê Lợi, Q1, TP.HCM' },
      { id: 10235, name: 'Trần Thị Bình', contactNumber: '0912345678', email: 'binh.tran@yahoo.com', orderCount: 8, address: '45 Nguyễn Huệ, Q1, TP.HCM' },
      { id: 10236, name: 'Lê Hoàng Cường', contactNumber: '0923456789', email: 'cuong.le@outlook.com', orderCount: 23, address: '78 Hai Bà Trưng, Q3, TP.HCM' },
    ],
  },
  lookupOrder: {
    orders: [
      { id: 'ORD-2026001', code: 'ORD-2026001', customerName: 'Nguyễn Văn An', customerPhone: '0901234567', statusValue: 1, statusText: 'Hoàn thành', totalPayment: 1250000, createdDate: '2026-03-28', address: '123 Lê Lợi, Q1, TP.HCM',
        items: [{ name: 'Áo Thun Basic Cotton', code: 'SP001', quantity: 2, price: 199000 }, { name: 'Nón Bucket Unisex', code: 'SP005', quantity: 1, price: 150000 }, { name: 'Giày Sneaker Trắng', code: 'SP003', quantity: 1, price: 890000 }],
        paymentMethod: 'bank_transfer', shippingFee: 30000, discount: 217000, note: 'Giao giờ hành chính', trackingCode: 'NVN26S0001234' },
      { id: 'ORD-2026002', code: 'ORD-2026002', customerName: 'Trần Thị Bình', customerPhone: '0912345678', statusValue: 0, statusText: 'Đang xử lý', totalPayment: 890000, createdDate: '2026-03-29', address: '45 Nguyễn Huệ, Q1, TP.HCM',
        items: [{ name: 'Giày Sneaker Trắng', code: 'SP003', quantity: 1, price: 890000 }],
        paymentMethod: 'cod', shippingFee: 25000, discount: 0, note: '' },
      { id: 'ORD-2026003', code: 'ORD-2026003', customerName: 'Phạm Minh Đức', customerPhone: '0933456789', statusValue: 1, statusText: 'Hoàn thành', totalPayment: 2340000, createdDate: '2026-03-30', address: '90 Trần Hưng Đạo, Q5, TP.HCM',
        items: [{ name: 'Túi Xách Da Cao Cấp', code: 'SP004', quantity: 1, price: 1250000 }, { name: 'Đồng Hồ Classic Silver', code: 'SP006', quantity: 1, price: 2500000 }],
        paymentMethod: 'card', shippingFee: 0, discount: 1410000, note: 'VIP customer', trackingCode: 'NVN26S0005678' },
      { id: 'ORD-2026004', code: 'ORD-2026004', customerName: 'Lê Thị E', customerPhone: '0944567890', statusValue: 2, statusText: 'Đã hủy', totalPayment: 450000, createdDate: '2026-03-30', address: '12 Phạm Ngọc Thạch, Q3, TP.HCM',
        items: [{ name: 'Quần Jean Slim Fit', code: 'SP002', quantity: 1, price: 450000 }],
        paymentMethod: 'cod', shippingFee: 30000, discount: 30000, note: 'Khách đổi ý', cancelReason: 'Khách yêu cầu hủy' },
      { id: 'ORD-2026005', code: 'ORD-2026005', customerName: 'Võ Hoàng F', customerPhone: '0955678901', statusValue: 0, statusText: 'Chờ thanh toán', totalPayment: 3100000, createdDate: '2026-03-31', address: '55 Võ Văn Tần, Q3, TP.HCM',
        items: [{ name: 'Đồng Hồ Classic Silver', code: 'SP006', quantity: 1, price: 2500000 }, { name: 'Ví Da Nam Compact', code: 'SP011', quantity: 1, price: 245000 }, { name: 'Dây Chuyền Bạc 925', code: 'SP012', quantity: 1, price: 380000 }],
        paymentMethod: 'momo', shippingFee: 0, discount: 25000, note: 'Gói quà tặng' },
    ],
  },
  lookupProduct: {
    products: [
      { id: 'SP001', code: 'SP001', name: 'Áo Thun Basic Cotton', basePrice: 199000, onHand: 142 },
      { id: 'SP002', code: 'SP002', name: 'Quần Jean Slim Fit', basePrice: 450000, onHand: 67 },
      { id: 'SP003', code: 'SP003', name: 'Giày Sneaker Trắng', basePrice: 890000, onHand: 23 },
      { id: 'SP004', code: 'SP004', name: 'Túi Xách Da Cao Cấp', basePrice: 1250000, onHand: 8 },
      { id: 'SP005', code: 'SP005', name: 'Nón Bucket Unisex', basePrice: 150000, onHand: 210 },
      { id: 'SP006', code: 'SP006', name: 'Đồng Hồ Classic Silver', basePrice: 2500000, onHand: 5 },
      { id: 'SP007', code: 'SP007', name: 'Kính Mát Thời Trang', basePrice: 350000, onHand: 44 },
    ],
  },
  getTransactions: {
    transactions: [
      { when: '2026-03-31 10:15', in: 1250000, description: 'CK tu NGUYEN VAN AN - Thanh toan don ORD-2026001' },
      { when: '2026-03-31 09:45', in: 890000, description: 'CK tu TRAN THI BINH - Mua hang online' },
      { when: '2026-03-30 16:20', in: 2340000, description: 'CK tu PHAM MINH DUC - Don hang ORD-2026003' },
      { when: '2026-03-30 11:00', in: 150000, description: 'CK tu LE THI E - Dat coc don hang' },
      { when: '2026-03-29 22:35', in: 5600000, description: 'CK tu VO HOANG F - Thanh toan don lon' },
    ],
  },
  createOrder: {
    success: true,
    order: { id: 'ORD-2026099', code: 'ORD-2026099' },
  },
};

function fakeExecute(_integrationId: string, action: string, _params: Record<string, any>): Promise<any> {
  return new Promise(resolve => {
    setTimeout(() => {
      const data = FAKE_RESULTS[action] || { message: tr('Fake: Không có dữ liệu mẫu cho action này') };
      resolve({ success: true, data });
    }, 600 + Math.random() * 800);
  });
}

function firstNonEmptyString(...values: any[]): string {
  for (const value of values) {
    if (Array.isArray(value)) {
      const nested = firstNonEmptyString(...value);
      if (nested) return nested;
      continue;
    }
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

function firstFiniteNumber(...values: any[]): number {
  for (const value of values) {
    if (value === '' || value == null) continue;
    const num = typeof value === 'number' ? value : Number(value);
    if (Number.isFinite(num)) return num;
  }
  return 0;
}

function compactJoin(parts: any[], separator = ', '): string {
  return parts
    .map(part => (typeof part === 'string' ? part.trim() : part))
    .filter(Boolean)
    .join(separator);
}

function formatLooseAddress(address: any): string {
  if (!address) return '';
  if (typeof address === 'string') return address.trim();

  return firstNonEmptyString(
    address.fullAddress,
    address.full_address,
    address.address1,
    compactJoin([
      address.address,
      address.ward_name || address.ward || address.commune_name || address.commnue_name,
      address.district_name || address.district,
      address.province_name || address.province,
    ]),
  );
}

function normalizePhoneDisplay(phone: string): string {
  if (!phone) return phone;
  const digits = phone.startsWith('+') ? phone.slice(1) : phone;
  if (digits.startsWith('84') && digits.length >= 11) return '0' + digits.slice(2);
  return phone;
}

function extractPhoneValue(...values: any[]): string {
  for (const value of values) {
    if (!value) continue;
    if (Array.isArray(value)) {
      const nested = extractPhoneValue(...value);
      if (nested) return nested;
      continue;
    }
    if (typeof value === 'object') {
      const nested = extractPhoneValue(
        value.phone,
        value.phone_number,
        value.mobile,
        value.contactNumber,
        value.number,
      );
      if (nested) return nested;
      continue;
    }
    const text = firstNonEmptyString(value);
    if (text) return normalizePhoneDisplay(text);
  }
  return '';
}

function firstNonEmptyArray<T = any>(...values: any[]): T[] {
  for (const value of values) {
    if (Array.isArray(value) && value.length > 0) return value;
  }
  return [];
}

function normalizeCustomerForDisplay(customer: any) {
  const orderCount = Array.isArray(customer?.purchaseHistory)
    ? customer.purchaseHistory.length
    : customer?.orderCount ?? customer?.order_count ?? customer?.succeed_order_count ?? undefined;

  return {
    id: firstNonEmptyString(customer?.id, customer?.customerId, customer?.customer_id, customer?.fb_id),
    name: firstNonEmptyString(customer?.name, customer?.fullName, customer?.contactName, customer?.username) || '-',
    phone: extractPhoneValue(
      customer?.contactNumber,
      customer?.phone,
      customer?.mobile,
      customer?.phone_number,
      customer?.phone_numbers,
    ),
    email: firstNonEmptyString(customer?.email, customer?.emails),
    address: firstNonEmptyString(
      customer?.address,
      customer?.fullAddress,
      customer?.full_address,
      formatLooseAddress(customer?.shipping_address),
      formatLooseAddress(customer?.defaultAddress),
      formatLooseAddress(customer?.shop_customer_addresses?.[0]),
    ),
    orderCount,
    purchasedAmount: firstFiniteNumber(customer?.purchased_amount, customer?.total_amount, customer?.total_spent),
  };
}

function normalizeOrderItem(item: any) {
  const quantity = firstFiniteNumber(item?.quantity, item?.qty, item?.total_quantity, item?.item_quantity, item?.product_quantity, 1) || 1;
  const totalLinePrice = firstFiniteNumber(item?.total_price, item?.line_total, item?.amount, item?.sub_total);
  const directPrice = firstFiniteNumber(
    item?.price,
    item?.displaySalePrice,        // Nhanh.vn
    item?.priceAfterVAT,           // Nhanh.vn fallback
    item?.unit_price,
    item?.basePrice,
    item?.retail_price,
    item?.final_price,
    item?.item_price,
    item?.product_info?.price,
    item?.product_info?.retail_price,
  );
  const price = directPrice || (totalLinePrice > 0 ? totalLinePrice / quantity : 0);

  return {
    quantity,
    price,
    name: firstNonEmptyString(
      item?.name,
      item?.productName,
      item?.title,
      item?.fullName,
      item?.product_info?.name,
      item?.product_info?.title,
      item?.variation_info?.name,
      item?.variation_name,
      item?.product_name,
      item?.sku,
    ) || '-',
    code: firstNonEmptyString(
      item?.code,
      item?.sku,
      item?.barcode,
      item?.productCode,
      item?.product_info?.code,
      item?.product_info?.sku,
      item?.variation_id,
      item?.product_id,
    ),
  };
}

// ── Nhanh.vn order status (codes and names: shared/integrations/pos/nhanhOrderStatus.ts) ──
const NHANH_STATUS_LABELS: Record<string, string> = {
  'Đơn mới': tr('Đơn mới'),
  'Đang xác nhận': tr('Đang xác nhận'),
  'Chờ khách xác nhận': tr('Chờ khách xác nhận'),
  'Đã xác nhận': tr('Đã xác nhận'),
  'Đang đóng gói': tr('Đang đóng gói'),
  'Đã đóng gói': tr('Đã đóng gói'),
  'Chờ thu gom': tr('Chờ thu gom'),
  'Đổi kho xuất hàng': tr('Đổi kho xuất hàng'),
  'Đang chuyển': tr('Đang chuyển'),
  'Thành công': tr('Thành công'),
  'Đang chuyển hoàn': tr('Đang chuyển hoàn'),
  'Xác nhận hoàn': tr('Xác nhận hoàn'),
  'Đã chuyển hoàn': tr('Đã chuyển hoàn'),
  'Hãng vận chuyển hủy đơn': tr('Hãng vận chuyển hủy đơn'),
  'Khách hủy': tr('Khách hủy'),
  'Hệ thống hủy': tr('Hệ thống hủy'),
  'Thất bại': tr('Thất bại'),
  'Hết hàng': tr('Hết hàng'),
};

const STAGE_COLORS: Record<OrderStage, string> = {
  new: 'bg-blue-900/50 text-blue-400',
  processing: 'bg-cyan-900/50 text-cyan-400',
  shipping: 'bg-yellow-900/50 text-yellow-400',
  completed: 'bg-green-900/50 text-green-400',
  returning: 'bg-orange-900/50 text-orange-700 dark:text-orange-400',
  returned: 'bg-orange-900/50 text-orange-700 dark:text-orange-400',
  canceled: 'bg-red-900/50 text-red-700 dark:text-red-400',
  failed: 'bg-red-900/50 text-red-700 dark:text-red-400',
};

function formatUnixTimestamp(ts: number | string | undefined): string {
  if (ts == null || ts === '') return '';
  const num = typeof ts === 'string' ? parseInt(ts, 10) : ts;
  if (!Number.isFinite(num) || num <= 0) return '';
  return new Date(num * 1000).toLocaleString(appLocale(), {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

const ORDER_STATUS_LABELS: Record<string, string> = {
  completed: tr('Hoàn thành'),
  complete: tr('Hoàn thành'),
  delivered: tr('Đã giao'),
  shipping: tr('Đang giao'),
  delivering: tr('Đang giao'),
  pending: tr('Đang xử lý'),
  processing: tr('Đang xử lý'),
  unpaid: tr('Chờ thanh toán'),
  waiting_for_payment: tr('Chờ thanh toán'),
  cancelled: tr('Đã hủy'),
  canceled: tr('Đã hủy'),
  removed: tr('Đã hủy'),
  failed: tr('Thất bại'),
  draft: tr('Nháp'),
};

function normalizeOrderStatus(rawStatus: any, numericStatus: any): { text: string; color: string } {
  const rawText = firstNonEmptyString(rawStatus);
  const normalizedKey = rawText.toLowerCase();
  const text = rawText
    ? (ORDER_STATUS_LABELS[normalizedKey] || rawText)
    : numericStatus === 1
    ? tr('Hoàn thành')
    : numericStatus === 2
    ? tr('Đã hủy')
    : numericStatus === 0
    ? tr('Đang xử lý')
    : numericStatus != null
    ? `#${numericStatus}`
    : '-';

  if (['completed', 'complete', 'delivered', 'hoàn thành'].includes(normalizedKey) || numericStatus === 1) {
    return { text, color: 'bg-green-900/50 text-green-400' };
  }
  if (['cancelled', 'canceled', 'removed', 'failed', 'đã hủy', 'đã huỷ'].includes(normalizedKey) || numericStatus === 2) {
    return { text, color: 'bg-red-900/50 text-red-700 dark:text-red-400' };
  }
  if (['pending', 'processing', 'unpaid', 'waiting_for_payment', 'shipping', 'delivering', 'draft'].includes(normalizedKey) || numericStatus === 0) {
    return { text, color: 'bg-yellow-900/50 text-yellow-400' };
  }
  return { text, color: 'bg-muted text-muted-foreground' };
}

function resolveOrderPaymentMethod(order: any): string {
  const explicit = firstNonEmptyString(order?.paymentMethod, order?.payment_method);
  if (explicit) return explicit;
  if (firstFiniteNumber(order?.charged_by_momo) > 0) return 'momo';
  if (firstFiniteNumber(order?.charged_by_card) > 0) return 'card';
  if (firstFiniteNumber(order?.charged_by_qrpay) > 0) return 'qrpay';
  if (firstFiniteNumber(order?.cash) > 0) return 'cash';
  if (firstFiniteNumber(order?.cod, order?.money_to_collect) > 0) return 'cod';
  return '';
}

function normalizeOrderForDisplay(order: any) {
  // ── Nhanh.vn nested structure detection ──────────────────────────────────
  if (order?.info != null && order.info?.id != null && order?.shippingAddress != null) {
    const info    = order.info;
    const addr    = order.shippingAddress;
    const payment = order.payment ?? {};
    const products: any[] = order.products || [];

    const nhanhStatus = nhanhOrderStatus(info?.status);
    const statusResult = nhanhStatus ? { text: NHANH_STATUS_LABELS[nhanhStatus.name] || nhanhStatus.name, color: STAGE_COLORS[nhanhStatus.stage] } : {
      text: info?.status != null ? `#${info.status}` : '-',
      color: 'bg-muted text-muted-foreground',
    };

    const items = products.map(normalizeOrderItem);
    const customerName  = firstNonEmptyString(addr?.name);
    const customerPhone = firstNonEmptyString(addr?.mobile, addr?.phone);

    return {
      code: firstNonEmptyString(info?.id),
      statusText: statusResult.text,
      statusColor: statusResult.color,
      customerSummary: compactJoin([customerName, customerPhone], ' · '),
      items,
      itemCount: items.length,
      address: compactJoin([addr?.address, addr?.location]),
      trackingCode: '',
      trackingLink: firstNonEmptyString(info?.trackingUrl),
      orderLink: '',
      sourceName: '',
      sellerName: firstNonEmptyString(info?.packName, info?.customerCareName),
      deliveryPartner: '',
      moneyToCollect: firstFiniteNumber(payment?.codAmount),
      note: firstNonEmptyString(info?.note),
      cancelReason: '',
      payMethod: firstFiniteNumber(payment?.codAmount) > 0 ? 'cod' : '',
      shippingFee: firstFiniteNumber(payment?.shipFee),
      discount: firstFiniteNumber(payment?.discount?.amount),
      total: firstFiniteNumber(payment?.codAmount, payment?.businessPayment),
      createdDate: formatUnixTimestamp(info?.createdAt),
    };
  }

  // ── Generic / other platforms ─────────────────────────────────────────────
  const items = firstNonEmptyArray(order?.items, order?.orderDetails, order?.line_items, order?.invoiceDetails).map(normalizeOrderItem);
  // KiotViet: `statusValue` is the text ("Hoàn thành"), `status` its code (3): the text wins, a code alone says nothing here
  const statusText = typeof order?.statusValue === 'string' ? order.statusValue : '';
  const status = normalizeOrderStatus(
    order?.statusText || order?.status_name || order?.statusName || statusText || order?.status,
    statusText ? undefined : order?.statusValue ?? (typeof order?.status === 'number' ? order.status : undefined),
  );
  const customerName = firstNonEmptyString(
    order?.customerName,
    order?.bill_full_name,
    order?.customer?.name,
    order?.shipping_address?.full_name,
  );
  const customerPhone = extractPhoneValue(
    order?.customerPhone,
    order?.bill_phone_number,
    order?.customer?.contactNumber,
    order?.customer?.phone,
    order?.customer?.phone_numbers,
    order?.shipping_address?.phone_number,
    order?.shipping_address?.phone,
  );

  return {
    code: firstNonEmptyString(order?.code, order?.orderCode, order?.order_code, order?.id),
    statusText: status.text,
    statusColor: status.color,
    customerSummary: compactJoin([customerName, customerPhone], ' · '),
    items,
    itemCount: firstFiniteNumber(order?.items_length, order?.total_quantity, items.length),
    address: firstNonEmptyString(
      order?.address,
      order?.shipAddress,
      order?.customerAddress,
      formatLooseAddress(order?.shipping_address),
      formatLooseAddress(order?.shippingAddress),
    ),
    trackingCode: firstNonEmptyString(
      order?.trackingCode,
      order?.deliveryCode,
      order?.shippingTrackingCode,
      order?.partner?.tracking_code,
      order?.partner?.tracking_number,
    ),
    trackingLink: firstNonEmptyString(order?.tracking_link, order?.trackingLink, order?.partner?.tracking_link),
    orderLink: firstNonEmptyString(order?.order_link, order?.link),
    sourceName: firstNonEmptyString(order?.order_sources_name, order?.source_name, order?.sourceName),
    sellerName: firstNonEmptyString(order?.assigning_seller?.name, order?.sellerName, order?.saleName),
    deliveryPartner: firstNonEmptyString(order?.partner?.name, order?.partner?.delivery_name, order?.shippingCarrier, order?.carrierName),
    moneyToCollect: firstFiniteNumber(order?.money_to_collect, order?.cod),
    note: firstNonEmptyString(order?.note, order?.note_print, order?.description),
    cancelReason: firstNonEmptyString(order?.cancelReason, order?.returned_reason_name, order?.returned_reason),
    payMethod: resolveOrderPaymentMethod(order),
    shippingFee: firstFiniteNumber(order?.shippingFee, order?.shipping_fee, order?.orderDelivery?.price),
    discount: firstFiniteNumber(order?.discount, order?.total_discounts, order?.discountAmount, order?.total_discount),
    total: firstFiniteNumber(
      order?.totalPayment,
      order?.total_price_after_sub_discount,
      order?.total_price,
      order?.total,
      order?.calcTotalMoney,
      order?.money_to_collect,
    ),
    createdDate: firstNonEmptyString(order?.createdDate, order?.inserted_at, order?.created_at, order?.purchaseDate, order?.updated_at),
  };
}

function getPagedResultMeta(data: any, fallbackPage = 1, fallbackPageSize = DEFAULT_PAGE_SIZE) {
  const rows = firstNonEmptyArray(
    data?.customers,
    data?.orders,
    data?.products,
    data?.transactions,
    data?.data?.customers,
    data?.data?.orders,
    data?.data?.products,
  );
  const page = firstFiniteNumber(data?.page, fallbackPage) || fallbackPage;
  const pageSize = firstFiniteNumber(data?.pageSize, fallbackPageSize) || fallbackPageSize;
  const rawTotal = data?.total;
  const total = rawTotal == null || rawTotal === '' ? undefined : Number(rawTotal);
  const explicitHasNext = typeof data?.hasNext === 'boolean' ? data.hasNext : undefined;

  return {
    page,
    pageSize,
    total: Number.isFinite(total as number) ? total : undefined,
    hasNext: explicitHasNext ?? (rows.length >= pageSize && rows.length > 0),
  };
}

function normalizeProductForDisplay(product: any) {
  const nestedProduct = product?.product_info || product?.product || product?.item || {};
  return {
    image: firstNonEmptyString(
      product?.images?.avatar,          // Nhanh.vn: images.avatar (string)
      product?.images?.[0]?.url,
      product?.images?.[0]?.src,
      product?.image?.src,
      product?.image_url,
      product?.imageUrl,
      product?.image,
      product?.avatar,
      nestedProduct?.images?.[0]?.url,
      nestedProduct?.images?.[0]?.src,
      nestedProduct?.image_url,
      nestedProduct?.imageUrl,
      nestedProduct?.image,
      nestedProduct?.avatar,
      product?.smallImage,
      product?.thumbnail,
    ),
    price: firstFiniteNumber(
      product?.prices?.retail,           // Nhanh.vn: prices.retail
      product?.basePrice,
      product?.price,
      product?.retailPrice,
      product?.retail_price,
      product?.final_price,
      product?.variants?.[0]?.price,
      nestedProduct?.price,
      nestedProduct?.retailPrice,
      nestedProduct?.retail_price,
    ),
    stock: firstFiniteNumber(
      product?.inventory?.remain,        // Nhanh.vn: inventory.remain
      product?.onHand,
      product?.inventory_quantity,
      product?.stock,
      product?.remaining,
      product?.quantity,
      product?.available,
      nestedProduct?.onHand,
      nestedProduct?.inventory_quantity,
      nestedProduct?.stock,
      nestedProduct?.remaining,
    ),
    name: firstNonEmptyString(
      product?.name,
      product?.fullName,
      product?.productName,
      product?.title,
      product?.variation_name,
      product?.product_name,
      nestedProduct?.name,
      nestedProduct?.fullName,
      nestedProduct?.title,
    ) || '-',
    code: firstNonEmptyString(
      product?.code,
      product?.sku,
      product?.barcode,
      product?.display_id,
      product?.variation_id,
      product?.id,
      nestedProduct?.code,
      nestedProduct?.sku,
      nestedProduct?.id,
    ),
  };
}

// ─── OrderCard - expandable order detail ─────────────────────────────────────
function OrderCard({ o }: { o: any }) {
  const [expanded, setExpanded] = React.useState(false);
  const normalized = normalizeOrderForDisplay(o);

  const PAY_LABEL: Record<string, string> = {
    cod: 'COD', cash: tr('Tiền mặt'), bank_transfer: tr('Chuyển khoản'),
    card: trc('cách trả tiền', 'Thẻ'), momo: 'MoMo', zalopay: 'ZaloPay', vnpay: 'VNPay', qrpay: 'QRPay',
  };
  const hasDetail =
    normalized.items.length > 0 ||
    normalized.itemCount > 0 ||
    normalized.address ||
    normalized.trackingCode ||
    normalized.trackingLink ||
    normalized.orderLink ||
    normalized.note ||
    normalized.cancelReason ||
    normalized.payMethod ||
    normalized.shippingFee > 0 ||
    normalized.deliveryPartner ||
    normalized.sellerName ||
    normalized.sourceName ||
    normalized.moneyToCollect > 0;

  return (
    <div className="bg-muted/50 rounded-lg overflow-hidden border border-input/30">
      {/* ── Header ── */}
      <button
        onClick={() => hasDetail && setExpanded(v => !v)}
        className={`w-full px-3 py-2 text-left ${hasDetail ? 'hover:bg-muted/60 transition-colors' : ''}`}
      >
        <div className="flex items-center justify-between mb-0.5">
          <p className="text-xs font-semibold text-foreground font-mono">#{normalized.code || '-'}</p>
          <span className={`text-[0.625rem] px-1.5 py-0.5 rounded-md font-medium ${normalized.statusColor}`}>
            {normalized.statusText}
          </span>
        </div>
        <div className="flex items-center justify-between gap-1">
          <p className="text-[0.6875rem] text-muted-foreground truncate">{normalized.customerSummary || '-'}</p>
          <div className="flex items-center gap-1 flex-shrink-0">
            <span className="text-xs font-semibold text-blue-400">{trx('{{v1}}đ', { v1: normalized.total.toLocaleString(appLocale()) })}</span>
            {hasDetail && (
              <svg className={`w-3 h-3 text-muted-foreground transition-transform ${expanded ? 'rotate-180' : ''}`}
                viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <polyline points="6 9 12 15 18 9"/>
              </svg>
            )}
          </div>
        </div>
        {normalized.createdDate && <p className="text-[0.625rem] text-muted-foreground mt-0.5">{normalized.createdDate}</p>}
      </button>

      {/* ── Expandable detail ── */}
      {expanded && (
        <div className="border-t border-input/40 px-3 py-2 space-y-2 bg-card/40">
          {/* Items list */}
          {(normalized.items.length > 0 || normalized.itemCount > 0) && (
            <div>
              <p className="text-[0.625rem] text-muted-foreground font-semibold uppercase tracking-wide mb-1">
                {trx('Sản phẩm ({{v1}})', { v1: normalized.itemCount || normalized.items.length })}
              </p>
              {normalized.items.length > 0 ? (
                <div className="space-y-1">
                  {normalized.items.map((item: any, j: number) => {
                    return (
                      <div key={j} className="flex items-start justify-between gap-2">
                        <div className="flex items-baseline gap-1 min-w-0 flex-1">
                          <span className="text-[0.6875rem] text-muted-foreground flex-shrink-0">{item.quantity}×</span>
                          <span className="text-[0.6875rem] text-foreground leading-snug truncate">{item.name}</span>
                        </div>
                        <span className="text-[0.6875rem] text-muted-foreground flex-shrink-0">
                          {trx('{{v1}}đ', { v1: (Number(item.price) * Number(item.quantity)).toLocaleString(appLocale()) })}
                        </span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-[0.6875rem] text-muted-foreground">{tr('Có sản phẩm trong đơn nhưng API chưa trả chi tiết từng dòng.')}</p>
              )}
            </div>
          )}

          {/* Fee summary */}
          {(normalized.shippingFee > 0 || normalized.discount > 0) && (
            <div className="space-y-0.5 border-t border-border/40 pt-1.5">
              {normalized.shippingFee > 0 && (
                <div className="flex justify-between">
                  <span className="text-[0.6875rem] text-muted-foreground">{trx('<0/> Phí ship:', { 0: <TruckIcon className="w-3 h-3 inline" /> })}</span>
                  <span className="text-[0.6875rem] text-foreground/80">{trx('+{{v1}}đ', { v1: normalized.shippingFee.toLocaleString(appLocale()) })}</span>
                </div>
              )}
              {normalized.discount > 0 && (
                <div className="flex justify-between">
                  <span className="text-[0.6875rem] text-muted-foreground">{trx('<0/> Giảm giá:', { 0: <TagIcon className="w-3 h-3 inline" /> })}</span>
                  <span className="text-[0.6875rem] text-orange-700 dark:text-orange-400">{trx('-{{v1}}đ', { v1: normalized.discount.toLocaleString(appLocale()) })}</span>
                </div>
              )}
            </div>
          )}

          {/* Payment */}
          {normalized.payMethod && (
            <div className="flex items-center gap-1.5">
<CreditCardIcon className="w-3 h-3 text-muted-foreground" />
              <span className="text-[0.6875rem] text-foreground/80">{PAY_LABEL[normalized.payMethod] || normalized.payMethod}</span>
            </div>
          )}

          {normalized.moneyToCollect > 0 && (
            <div className="flex items-center gap-1.5">
              <DollarIcon className="w-3 h-3 text-muted-foreground" />
              <span className="text-[0.6875rem] text-foreground/80">{trx('Thu hộ: {{v1}}đ', { v1: normalized.moneyToCollect.toLocaleString(appLocale()) })}</span>
            </div>
          )}

          {(normalized.sourceName || normalized.sellerName || normalized.deliveryPartner) && (
            <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
              {normalized.sourceName && <p className="text-[0.6875rem] text-muted-foreground">{trx('<0/> Nguồn: {{sourceName}}', { 0: <GlobeIcon className="w-3 h-3 inline" />, sourceName: normalized.sourceName })}</p>}
              {normalized.sellerName && <p className="text-[0.6875rem] text-muted-foreground">{trx('<0/> Phụ trách: {{sellerName}}', { 0: <UserIcon className="w-3 h-3 inline" />, sellerName: normalized.sellerName })}</p>}
              {normalized.deliveryPartner && <p className="text-[0.6875rem] text-muted-foreground">{trx('<0/> DVVC: {{deliveryPartner}}', { 0: <TruckIcon className="w-3 h-3 inline" />, deliveryPartner: normalized.deliveryPartner })}</p>}
            </div>
          )}

          {/* Address */}
          {normalized.address && (
            <div className="flex items-start gap-1.5">
              <MapPinIcon className="w-3 h-3 text-muted-foreground mt-0.5 flex-shrink-0" />
              <p className="text-[0.6875rem] text-muted-foreground leading-snug">{normalized.address}</p>
            </div>
          )}

          {/* Tracking */}
          {normalized.trackingCode && (
            <div className="flex items-center gap-1.5">
              <PackageIcon className="w-3 h-3 text-muted-foreground flex-shrink-0" />
              <span className="text-[0.6875rem] text-blue-400 font-mono">{normalized.trackingCode}</span>
            </div>
          )}

          {normalized.trackingLink && (
            <div className="flex items-start gap-1.5">
              <LinkIcon className="w-3 h-3 text-muted-foreground flex-shrink-0 mt-0.5" />
              <p className="text-[0.6875rem] text-blue-400 break-word">{normalized.trackingLink}</p>
            </div>
          )}

          {normalized.orderLink && (
            <div className="flex items-start gap-1.5">
              <FileTextIcon className="w-3 h-3 text-muted-foreground flex-shrink-0 mt-0.5" />
              <p className="text-[0.6875rem] text-blue-400 break-word">{normalized.orderLink}</p>
            </div>
          )}

          {/* Note */}
          {normalized.note && (
            <div className="flex items-start gap-1.5">
              <EditIcon className="w-3 h-3 text-muted-foreground flex-shrink-0 mt-0.5" />
              <p className="text-[0.6875rem] text-muted-foreground italic leading-snug">{normalized.note}</p>
            </div>
          )}

          {/* Cancel reason */}
          {normalized.cancelReason && (
            <div className="flex items-start gap-1.5 bg-red-900/20 rounded-lg px-2 py-1.5">
              <span className="text-[0.625rem] text-red-400 flex-shrink-0"><CloseIcon className="w-3 h-3" /></span>
              <p className="text-[0.6875rem] text-red-400 leading-snug">{normalized.cancelReason}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ─── ProductCard - with image thumbnail ──────────────────────────────────────
function ProductCard({ p }: { p: any }) {
  const normalized = normalizeProductForDisplay(p);
  const img = normalized.image;
  const price = normalized.price;
  const stock = normalized.stock;
  const name  = normalized.name;
  const code  = normalized.code;

  return (
    <div className="bg-muted/50 rounded-lg px-2.5 py-2 flex items-center gap-2.5 border border-input/30">
      {/* Image or fallback */}
      <div className="w-10 h-10 rounded-lg bg-accent flex items-center justify-center flex-shrink-0 overflow-hidden border border-input/40">
        {img
          ? <img src={img} alt={name} className="w-full h-full object-cover"
              onError={e => { (e.target as HTMLImageElement).style.display = 'none'; (e.target as HTMLImageElement).parentElement!.textContent = 'SP'; }} />
          : <PackageIcon className="w-5 h-5" />}
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium text-foreground leading-snug truncate" title={name}>{name}</p>
        <div className="flex items-center gap-2 mt-0.5 flex-wrap">
          {code && <span className="text-[0.625rem] text-muted-foreground">{code}</span>}
          {price != null && (
            <span className="text-[0.6875rem] text-blue-400 font-medium">{trx('{{v1}}đ', { v1: Number(price).toLocaleString(appLocale()) })}</span>
          )}
          {stock != null && (
            <span className={`text-[0.625rem] ${Number(stock) > 0 ? 'text-green-500' : 'text-red-400'}`}>
              {trx('kho: {{stock}}', { stock })}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Result Formatter ─────────────────────────────────────────────────────────

function formatResult(_action: string, data: any): React.ReactNode {
  if (!data) return <span className="text-muted-foreground text-xs">{tr('Không có kết quả')}</span>;

  // Customers
  if (data.customers !== undefined) {
    const customers: any[] = data.customers || [];
    if (!customers.length) return <span className="text-yellow-400 text-xs">{trx('<0/> Không tìm thấy khách hàng', { 0: <AlertIcon className="w-3 h-3 inline" /> })}</span>;
    return (
      <div className="space-y-1.5">
        {customers.map((c: any, i: number) => {
          const customer = normalizeCustomerForDisplay(c);
          return (
            <div key={i} className="bg-muted/50 rounded-lg px-3 py-2 border border-input/30">
              <p className="text-xs font-medium text-foreground">{customer.name}</p>
              <p className="text-[0.6875rem] text-muted-foreground">{compactJoin([customer.phone, customer.email], ' · ') || '-'}</p>
              <p className="text-[0.625rem] text-muted-foreground">
                {trx('ID: {{v1}} · Đơn: {{v2}}', { v1: customer.id || '-', v2: customer.orderCount ?? '-' })}
                {customer.purchasedAmount > 0 ? tr(' · Mua: {{v1}}đ', { v1: customer.purchasedAmount.toLocaleString(appLocale()) }) : ''}
              </p>
              {customer.address && <p className="text-[0.625rem] text-muted-foreground mt-1 leading-snug"><MapPinIcon className="w-3 h-3 inline" /> {customer.address}</p>}
            </div>
          );
        })}
      </div>
    );
  }

  // Orders - uses an expandable OrderCard
  if (data.orders !== undefined || data.order !== undefined) {
    const orders: any[] = firstNonEmptyArray(data.orders, data.data?.orders, data.result?.orders, data.response?.orders);
    const normalizedOrders = orders.length > 0 ? orders : (data.order ? [data.order] : []);
    if (!normalizedOrders.length) return <span className="text-yellow-400 text-xs">{trx('<0/> Không tìm thấy đơn hàng', { 0: <AlertIcon className="w-3 h-3 inline" /> })}</span>;
    return (
      <div className="space-y-1.5">
        <p className="text-[0.625rem] text-muted-foreground">{tr('Nhấn vào đơn để xem chi tiết ↓')}</p>
        {normalizedOrders.map((o: any, i: number) => <OrderCard key={i} o={o} />)}
      </div>
    );
  }

  // Products - uses a ProductCard with an image
  if (data.products !== undefined) {
    const products: any[] = data.products || [];
    if (!products.length) return <span className="text-yellow-400 text-xs">{trx('<0/> Không tìm thấy sản phẩm', { 0: <AlertIcon className="w-3 h-3 inline" /> })}</span>;
    return (
      <div className="space-y-1.5">
        {products.map((p: any, i: number) => <ProductCard key={i} p={p} />)}
      </div>
    );
  }

  // Transactions
  if (data.transactions !== undefined) {
    const txs: any[] = data.transactions || [];
    if (!txs.length) return <span className="text-yellow-400 text-xs">{trx('<0/> Không có giao dịch', { 0: <AlertIcon className="w-3 h-3 inline" /> })}</span>;
    return (
      <div className="space-y-1.5">
        {txs.slice(0, 5).map((tx: any, i: number) => (
          <div key={i} className="bg-muted/60 rounded-lg px-3 py-2">
            <div className="flex justify-between">
              <span className="text-xs text-muted-foreground">{tx.when || tx.transactionDate || tx.created_at || '-'}</span>
              <span className={`text-xs font-medium ${(tx.in || tx.amount || 0) > 0 ? 'text-green-400' : 'text-red-400'}`}>
                {trx('+{{v1}}đ', { v1: (tx.in || tx.amount || 0).toLocaleString(appLocale()) })}
              </span>
            </div>
            <p className="text-[0.6875rem] text-foreground/80 truncate">{tx.description || tx.memo || tx.content || '-'}</p>
          </div>
        ))}
      </div>
    );
  }

  // CreateOrder success
  if (data.success && data.order) {
    const o = data.order;
    return (
      <div className="bg-green-900/30 border border-green-700/40 rounded-lg px-3 py-2">
        <p className="text-sm font-medium text-green-300">{trx('<0/> Tạo đơn thành công!', { 0: <CheckIcon className="w-4 h-4 inline" /> })}</p>
        <p className="text-xs text-green-400">{trx('Mã đơn: {{v1}}', { v1: o.code || o.id || o.orderId || '-' })}</p>
      </div>
    );
  }

  // Fallback
  return (
    <details className="text-xs">
      <summary className="text-muted-foreground cursor-pointer hover:text-foreground">{tr('Xem dữ liệu thô')}</summary>
      <pre className="bg-card rounded p-2 mt-1 overflow-x-auto text-green-300 text-[0.625rem] max-h-40">{JSON.stringify(data, null, 2)}</pre>
    </details>
  );
}

// ─── Main Component - Side Panel ──────────────────────────────────────────────

interface Props {
  onClose: () => void;
  contextPhone?: string;
  contextName?: string;
}

export default function IntegrationQuickPanel({ onClose, contextPhone, contextName }: Props) {
  const { setView, pinnedIntegrationShortcuts, pinIntegrationShortcut, unpinIntegrationShortcut, integrationPanelTarget, setIntegrationPanelTarget } = useAppStore();
  const [integrations, setIntegrations] = useState<SavedIntegration[]>([]);
  const [loadingIntegrations, setLoadingIntegrations] = useState(true);
  const [selectedIntegration, setSelectedIntegration] = useState<SavedIntegration | null>(null);
  const [selectedAction, setSelectedAction] = useState<QuickActionDef | null>(null);
  const [params, setParams] = useState<Record<string, string>>({});
  const [executing, setExecuting] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [resultMeta, setResultMeta] = useState<{ page: number; pageSize: number; total?: number; hasNext?: boolean } | null>(null);
  const [executedAction, setExecutedAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Pin picker: stores `integrationId:action` key of which action's picker is open
  const [pinPickerKey, setPinPickerKey] = useState<string | null>(null);
  // Ship Nhanh: connection gate inside the panel + attach-page row for the open conversation
  const [shipConnectOpen, setShipConnectOpen] = useState(false);
  const [attachingPage, setAttachingPage] = useState(false);
  const showNotification = useAppStore(s => s.showNotification);
  const shipState = useNhanhShipStore(s => s.state);
  const refreshShip = useNhanhShipStore(s => s.refresh);
  const accounts = useAccountStore(s => s.accounts);
  const activeAccountId = useAccountStore(s => s.activeAccountId);
  const activeThreadId = useChatStore(s => s.activeThreadId);
  const activeThreadType = useChatStore(s => s.activeThreadType);
  const shipConnected = shipState?.status === 'connected';
  // Red dot on the Ship Nhanh column (and the header link button) until Ship Nhanh is clicked here
  const shipNhanhSeen = useFeatureSeen('shipNhanh');
  const shipIsBoss = shipState?.isBossMachine !== false;
  const conversationAccount = accounts.find(item => item.zalo_id === activeAccountId) || null;
  const conversationPageId = activeAccountId ? pageIdOf(activeAccountId, conversationAccount?.channel) : '';
  const conversationPage = shipState?.pages.find(item => item.pageId === conversationPageId) || null;
  // "Đơn của khách": order count of the open conversation, in the corner of its card icon.
  const shipThreadOrderCount = useShipThreadOrders(activeAccountId, activeThreadId, 0).total;
  // Left edge drag: width in rem, saved per machine (deplao:integration-panel-width).
  const { widthRem, resizing: panelResizing, panelRef, startResize, resetWidth } = usePanelResize({
    storageKey: INTEGRATION_PANEL_WIDTH_KEY,
  });

  // No Escape or outside-click close: the panel is used next to the chat (copy from a message, paste here), so only ✕ or the
  // header / toolbar button closes it (App.tsx).

  // Load integrations
  useEffect(() => {
    if (DEV_MODE) {
      setIntegrations(FAKE_INTEGRATIONS);
      setSelectedIntegration(FAKE_INTEGRATIONS[0]);
      setLoadingIntegrations(false);
      return;
    }
    DataAccessor.getIntegrations().then(res => {
      if (res?.success) {
        const all = res.integrations || [];
        const connected = all.filter((i: any) => i.enabled && i.connectedAt && i.type !== NHANH_SHIP_QUICK_ID);
        setIntegrations(connected);
      }
      // Ship Nhanh is always the first column, connected or not (and on employee machines, where the list is empty).
      setSelectedIntegration(NHANH_SHIP_INTEGRATION);
      setLoadingIntegrations(false);
    }).catch(() => {
      setSelectedIntegration(NHANH_SHIP_INTEGRATION);
      setLoadingIntegrations(false);
    });
  }, []);

  useEffect(() => {
    setSelectedAction(null); setParams({}); setResult(null); setResultMeta(null); setExecutedAction(null); setError(null);
  }, [selectedIntegration]);

  // ── Auto-navigate to target (from pinned shortcut click) ───────────────────
  useEffect(() => {
    if (!integrationPanelTarget || loadingIntegrations) return;
    if (integrationPanelTarget.integrationId === NHANH_SHIP_QUICK_ID) {
      setSelectedIntegration(NHANH_SHIP_INTEGRATION);
      const act = NHANH_SHIP_ACTIONS.find(a => a.action === integrationPanelTarget.action);
      if (!shipConnected) {
        // Not connected yet: open the Ship Nhanh main screen (action list + intro with its Connect button).
        setSelectedAction(null);
        setShipConnectOpen(false);
      } else if (act && integrationPanelTarget.action !== 'center') {
        setSelectedAction(act);
      } else if (integrationPanelTarget.action === 'center') {
        window.dispatchEvent(new CustomEvent('nhanhship:openCenter', { detail: { section: 'overview' } }));
      }
      setIntegrationPanelTarget(null);
      return;
    }
    const intg = integrations.find(i => i.id === integrationPanelTarget.integrationId);
    if (intg) {
      setSelectedIntegration(intg);
      const actList = ACTIONS_BY_TYPE[intg.type] || [];
      const act = actList.find(a => a.action === integrationPanelTarget.action);
      if (act) setSelectedAction(act);
    }
    setIntegrationPanelTarget(null);
  }, [integrationPanelTarget, integrations, loadingIntegrations, setIntegrationPanelTarget, shipConnected]);

  useEffect(() => {
    if (!selectedAction) { setParams({}); return; }
    const pre: Record<string, string> = {};
    for (const f of selectedAction.fields) {
      if ((f.key === 'phone' || f.key === 'mobile') && contextPhone) pre[f.key] = contextPhone;
      else pre[f.key] = '';
    }
    setParams(pre);
    setResult(null); setResultMeta(null); setExecutedAction(null); setError(null);
  }, [selectedAction, contextPhone]);

  const getNestedError = useCallback((data: any, fallback: string): string | null => {
    if (!data || typeof data !== 'object') return null;
    if (data.success === false) return data.error || data.message || fallback;
    if (typeof data.error === 'string' && data.error.trim()) return data.error;
    return null;
  }, []);

  const buildDebugBlock = useCallback((action: string, actionParams: Record<string, any>, response?: any) => {
    if (!DEV_DEBUG || !selectedIntegration) return '';
    return `\n\n[DEBUG]\nIntegration: ${selectedIntegration.type}:${selectedIntegration.id}\nAction: ${action}\nParams: ${safeJson(actionParams)}\nResponse: ${safeJson(response)}`;
  }, [selectedIntegration]);

  const executeStrict = useCallback(async (action: string, actionParams: Record<string, any>, fallbackMessage: string) => {
    if (!selectedIntegration) throw new Error(tr('Chưa chọn tích hợp'));

    const res = DEV_MODE
      ? await fakeExecute(selectedIntegration.id, action, actionParams)
      : await ipc.integration?.execute(selectedIntegration.id, action, actionParams);

    const nestedError = getNestedError(res?.data, fallbackMessage);
    if (DEV_DEBUG) {
      console.groupCollapsed(`[IntegrationQuickPanel] ${selectedIntegration.type}.${action}`);
      console.log('params:', actionParams);
      console.log('res:', res);
      if (nestedError) console.warn('nestedError:', nestedError);
      console.groupEnd();
    }
    if (!res?.success || nestedError) {
      const msg = res?.error || nestedError || fallbackMessage;
      throw new Error(msg + buildDebugBlock(action, actionParams, res));
    }

    return res;
  }, [selectedIntegration, getNestedError, buildDebugBlock]);

  const runAction = useCallback(async (pageOverride?: number) => {
    if (!selectedIntegration || !selectedAction) return;
    setExecuting(true);
    setResult(null);
    setError(null);

    try {
      const cleanParams: Record<string, any> = {};
      for (const f of selectedAction.fields) {
        const v = params[f.key] ?? '';
        if (v !== '') cleanParams[f.key] = f.type === 'number' ? Number(v) : v;
      }

      if (PAGED_ACTIONS.has(selectedAction.action)) {
        cleanParams.page = pageOverride ?? 1;
        cleanParams.limit = Number(cleanParams.limit ?? resultMeta?.pageSize ?? DEFAULT_PAGE_SIZE);
      }

      let actionToExecute = selectedAction.action;
      if (
        selectedIntegration.type === 'pancake' &&
        selectedAction.action === 'lookupProduct' &&
        !String(cleanParams.keyword ?? '').trim() &&
        !String(cleanParams.code ?? '').trim()
      ) {
        actionToExecute = 'getProducts';
      }

      const res = await executeStrict(actionToExecute, cleanParams, tr('Thao tác thất bại'));
      if (DEV_DEBUG) {
        console.log('[IntegrationQuickPanel] execute success data:', res?.data);
      }
      setExecutedAction(actionToExecute);
      setResult(res?.data);
      setResultMeta(
        PAGED_ACTIONS.has(actionToExecute)
          ? getPagedResultMeta(res?.data || {}, cleanParams.page || 1, cleanParams.limit || DEFAULT_PAGE_SIZE)
          : null,
      );
    } catch (e: any) {
      const message = e?.message || tr('Lỗi không xác định');
      const debugBlock = DEV_DEBUG && selectedIntegration && selectedAction
        ? buildDebugBlock(selectedAction.action, params)
        : '';
      setResultMeta(null);
      setExecutedAction(null);
      setError(message.includes('[DEBUG]') ? message : message + debugBlock);
    }

    setExecuting(false);
  }, [selectedIntegration, selectedAction, params, resultMeta?.pageSize, executeStrict, buildDebugBlock]);

  const handleExecute = useCallback(async () => {
    await runAction(1);
  }, [runAction]);

  const handlePageChange = useCallback(async (nextPage: number) => {
    if (!selectedAction || !PAGED_ACTIONS.has(executedAction || selectedAction.action)) return;
    await runAction(Math.max(1, nextPage));
  }, [selectedAction, executedAction, runAction]);

  const handleBackToActions = useCallback(() => {
    setSelectedAction(null); setResult(null); setResultMeta(null); setExecutedAction(null); setError(null);
    setShipConnectOpen(false);
  }, []);

  const goToIntegrationPage = () => { onClose(); setView('integration'); };

  const isShipNhanh = selectedIntegration?.id === NHANH_SHIP_QUICK_ID;
  const actions = selectedIntegration
    ? (isShipNhanh ? NHANH_SHIP_ACTIONS : (ACTIONS_BY_TYPE[selectedIntegration.type] || []))
    : [];
  const showSidebar = !selectedAction;

  /** Attach the open conversation's page to Ship Nhanh on the shop machine (employees only see the request). */
  const attachConversationPage = async () => {
    if (!activeAccountId || attachingPage) return;
    setAttachingPage(true);
    try {
      const res = await shipCall('attachPage', { accountId: activeAccountId });
      if (!res.ok) {
        showNotification((res as { ok: false; error: ShipCallError }).error.message, 'error');
        return;
      }
      await refreshShip();
      showNotification(tr('Đã gắn page vào Ship Nhanh'), 'success');
    } finally {
      setAttachingPage(false);
    }
  };

  // The shop attaches the page right here; an employee can only ask the shop.
  const shipPageAction = shipIsBoss ? (
    <Button variant="link" size="sm" loading={attachingPage} onClick={() => void attachConversationPage()}>
      {tr('Gắn ngay')}
    </Button>
  ) : (
    <span className="text-13 text-muted-foreground">{tr('Nhờ chủ shop gắn page này')}</span>
  );
  const shipPageRow = shipConnected && activeAccountId && !conversationPage ? (
    <Notice tone="warning" action={shipPageAction}>{tr('Page này chưa dùng Ship Nhanh')}</Notice>
  ) : null;

  return (
    <div ref={panelRef} className="relative h-full flex flex-col bg-card border-l border-border overflow-hidden" style={{ width: `${widthRem}rem`, maxWidth: '100%' }}>
        {/* Drag handle on the left edge: drag left = wider, double-click = 26rem */}
        <div
          role="separator"
          aria-orientation="vertical"
          onMouseDown={startResize}
          onDoubleClick={resetWidth}
          title={tr('Kéo để đổi độ rộng')}
          className={`absolute inset-y-0 left-0 z-20 w-1.5 cursor-col-resize transition-colors ${panelResizing ? 'bg-primary/60' : 'bg-transparent hover:bg-primary/40'}`}
        />
        {/* ── Header ──────────────────────────────────────────── */}
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-border/60 flex-shrink-0 bg-card">
          <div className="flex items-center gap-3">
            <PluginIcon className="w-5 h-5" />
            <div>
              <p className="text-sm font-semibold text-foreground">{tr('Tích hợp nhanh')}</p>
              <p className="text-[0.6875rem] text-muted-foreground">
                {contextName ? <>{trx('Hội thoại: <0>{{contextName}}</0>', { 0: <span className="text-blue-400" />, contextName })}</> : tr('Tra cứu đơn, sản phẩm, vận chuyển...')}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={goToIntegrationPage}
              className="text-[0.6875rem] px-3 py-1.5 rounded-lg bg-muted hover:bg-accent text-foreground/80 hover:text-blue-400 transition-colors border border-input press-sm"
              title={tr('Mở trang cấu hình Tích hợp')}
            ><SettingsIcon className="w-4 h-4 inline" /></button>
            <button onClick={onClose} className="text-muted-foreground hover:text-blue-400 transition-colors p-1 rounded hover:bg-muted press-sm">
              <svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
              </svg>
            </button>
          </div>
        </div>

        {/* ── Body ────────────────────────────────────────────── */}
        {loadingIntegrations ? (
          <div className="flex-1 flex items-center justify-center">
            <Spinner size={6} />
          </div>
        ) : (
          /* ── Main layout - sidebar hidden once an action is selected ──── */
          <div className="flex-1 flex min-h-0 overflow-hidden">

            {/* Left sidebar - compact icon-only list (hidden once an action is selected) */}
            {showSidebar && (
              <div className="w-12 flex-shrink-0 border-r border-border/60 bg-card/80 flex flex-col items-center py-2 gap-1">
                {[NHANH_SHIP_INTEGRATION, ...integrations].map(intg => {
                  const meta = intg.id === NHANH_SHIP_QUICK_ID
                    ? { icon: <TruckIcon className="w-4 h-4" />, color: 'bg-primary text-primary-foreground', name: tr('Ship Nhanh') }
                    : TYPE_META[intg.type] || { icon: <PluginIcon className="w-4 h-4" />, color: 'bg-muted text-foreground', name: intg.type };
                  const isActive = selectedIntegration?.id === intg.id;
                  const connectedDot = intg.id === NHANH_SHIP_QUICK_ID ? shipConnected : true;
                  return (
                    <div key={intg.id} className="relative">
                      <button
                        onClick={() => { if (intg.id === NHANH_SHIP_QUICK_ID) markFeatureSeen('shipNhanh'); setSelectedIntegration(intg); setSelectedAction(null); setShipConnectOpen(false); }}
                        title={intg.id === NHANH_SHIP_QUICK_ID ? tr('Ship Nhanh') : intg.name}
                        className={`flex rounded-xl transition-[box-shadow,filter]
                          ${isActive
                            ? 'ring-2 ring-blue-400 ring-offset-1 ring-offset-background'
                            : 'hover:brightness-110'
                          }`}
                      >
                        <BrandLogo
                          brand={intg.id === NHANH_SHIP_QUICK_ID ? 'ship-nhanh' : integrationBrand(intg.type)}
                          size={36}
                          className="rounded-xl"
                          fallback={meta.icon}
                          fallbackClassName={meta.color}
                        />
                      </button>
                      {/* Green connected dot */}
                      {connectedDot && <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-green-500 border-2 border-border block" />}
                      {/* Red dot: Ship Nhanh not opened here yet */}
                      {intg.id === NHANH_SHIP_QUICK_ID && !shipNhanhSeen && <span aria-hidden className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full bg-destructive ring-2 ring-card pointer-events-none" />}
                    </div>
                  );
                })}
                {/* Add integration */}
                <button
                  onClick={goToIntegrationPage}
                  title={tr('Thêm tích hợp')}
                  className="mt-auto w-9 h-9 rounded-xl flex items-center justify-center text-muted-foreground hover:text-blue-400 hover:bg-card transition-colors text-lg press-sm"
                >
                  +
                </button>
              </div>
            )}

            {/* Right content - full width once an action is selected */}
            <div className="flex-1 flex flex-col min-w-0 overflow-hidden">

              {/* ── Action grid (no action selected yet) ─────────────── */}
              {selectedIntegration && !selectedAction && (
                <div className="flex-1 overflow-y-auto p-4 space-y-3">
                  {isShipNhanh && shipPageRow}
                  {isShipNhanh && shipConnectOpen ? (
                    <div className="space-y-2">
                      <PanelBackButton onClick={() => setShipConnectOpen(false)} />
                      <ConnectPanel compact onChanged={() => { setShipConnectOpen(false); void refreshShip(); }} />
                    </div>
                  ) : (
                  <>
                  <p className="text-xs text-muted-foreground mb-3">
                    {trx('Chọn thao tác cho <0>{{name}}</0>:', { 0: <span className="text-foreground font-medium" />, name: selectedIntegration.name })}
                  </p>
                  <div className="grid grid-cols-1 gap-2">
                    {actions.map(act => {
                      const pinKey = `${selectedIntegration.id}:${act.action}`;
                      const isPinned = pinnedIntegrationShortcuts.some(
                        s => s.integrationId === selectedIntegration.id && s.action === act.action
                      );
                      return (
                        <div key={act.action} className="relative group/act">
                          <button
                            onClick={() => {
                              if (isShipNhanh) markFeatureSeen('shipNhanh');
                              // Not connected: every Ship Nhanh card opens the compact ConnectPanel right here.
                              if (isShipNhanh && !shipConnected) { setShipConnectOpen(true); return; }
                              if (act.action === 'center') {
                                window.dispatchEvent(new CustomEvent('nhanhship:openCenter', { detail: { section: 'overview' } }));
                                return;
                              }
                              setSelectedAction(act);
                            }}
                            className={`w-full flex items-center gap-3 p-3 pr-10 rounded-xl bg-card hover:bg-muted border border-border/60 hover:border-blue-500/50 transition-colors text-left press-lg`}
                          >
                            <span className="relative flex-shrink-0">
                              {(isShipNhanh && SHIP_ACTION_ICONS[act.action]) || ACTION_ICONS[act.action] || <LightningIcon className="w-4 h-4" />}
                              {isShipNhanh && act.action === SHIP_CUSTOMER_ORDERS_ACTION ? (
                                <ShipOrdersCountBadge count={shipThreadOrderCount} className="-right-2.5 -top-2" />
                              ) : null}
                            </span>
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-foreground group-hover/act:text-primary">{act.label}</p>
                              <p className="text-[0.6875rem] text-muted-foreground leading-snug">{act.desc}</p>
                            </div>
                          </button>
                          {/* Pin button */}
                          {act.action !== 'center' && (<button
                            onClick={e => {
                              e.stopPropagation();
                              if (isPinned) {
                                const s = pinnedIntegrationShortcuts.find(p => p.integrationId === selectedIntegration.id && p.action === act.action);
                                if (s) unpinIntegrationShortcut(s.id);
                              } else {
                                setPinPickerKey(pinKey);
                              }
                            }}
                            title={isPinned ? tr('Gỡ ghim khỏi toolbar') : tr('Ghim ra thanh toolbar')}
                            className={`absolute top-1/2 -translate-y-1/2 right-2.5 w-7 h-7 rounded-lg flex items-center justify-center text-sm transition-[color,background-color,border-color,opacity,transform]
                              ${isPinned
                                ? 'text-yellow-400 bg-yellow-400/10 hover:bg-red-500/15 hover:text-red-400'
                                : 'text-muted-foreground hover:text-yellow-400 hover:bg-yellow-400/10 opacity-0 group-hover/act:opacity-100'} press-sm`}
                          >
                            {isPinned ? <PinIcon className="w-4 h-4" /> : <MapPinIcon className="w-4 h-4" />}
                          </button>)}
                          {/* Icon picker */}
                          {pinPickerKey === pinKey && (
                            <PinIconPicker
                              onSelect={icon => {
                                pinIntegrationShortcut({
                                  integrationId: selectedIntegration.id,
                                  integrationType: selectedIntegration.type,
                                  integrationName: selectedIntegration.name,
                                  action: act.action,
                                  actionLabel: act.label,
                                  icon,
                                });
                                setPinPickerKey(null);
                              }}
                              onClose={() => setPinPickerKey(null)}
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {!actions.length && (
                    <p className="text-sm text-muted-foreground text-center py-10">{trx('Chưa có thao tác nào cho {{name}}', { name: selectedIntegration.name })}</p>
                  )}
                  {isShipNhanh && (
                    <ShipNhanhIntro onConnect={shipConnected ? undefined : () => setShipConnectOpen(true)} />
                  )}
                  </>
                  )}
                </div>
              )}

              {/* ── POS Order Creation Panel ────────────────────── */}
              {selectedIntegration && selectedAction && selectedAction.action === 'createOrder' && !isShipNhanh && (
                <POSOrderPanel
                  integrationId={selectedIntegration.id}
                  integrationType={selectedIntegration.type}
                  integrationName={selectedIntegration.name}
                  onBack={handleBackToActions}
                  onExecuteSearch={async (action, searchParams) => {
                    return executeStrict(action, searchParams, tr('Tra cứu sản phẩm thất bại'));
                  }}
                  onSubmitOrder={async (orderData) => {
                    return executeStrict('createOrder', orderData, tr('Tạo đơn thất bại'));
                  }}
                  contextPhone={contextPhone}
                  contextName={contextName}
                />
              )}

              {/* ── Ship Nhanh: create order (the same form as the Trung tâm) ── */}
              {isShipNhanh && selectedAction && selectedAction.action === 'createOrder' && (
                <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
                  <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2 flex-shrink-0">
                    <PanelBackButton onClick={handleBackToActions} />
                    <span className="text-sm font-semibold text-foreground truncate">{tr('Tạo vận đơn')}</span>
                  </div>
                  {shipConnected ? (
                    <OrderForm
                      accountId={activeAccountId || undefined}
                      threadId={activeThreadId}
                      threadType={(activeThreadType === 1 ? 1 : 0)}
                      contactName={contextName || null}
                      contactPhone={contextPhone || null}
                      pageAction={shipPageAction}
                      onCreated={() => handleBackToActions()}
                      onCancel={handleBackToActions}
                    />
                  ) : (
                    <div className="p-4"><ConnectPanel compact onChanged={() => void refreshShip()} /></div>
                  )}
                </div>
              )}

              {/* ── Ship Nhanh: orders of this customer (conversation) ── */}
              {isShipNhanh && selectedAction && selectedAction.action === SHIP_CUSTOMER_ORDERS_ACTION && (
                <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
                  <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2 flex-shrink-0">
                    <PanelBackButton onClick={handleBackToActions} />
                    <span className="text-sm font-semibold text-foreground truncate">{tr('Đơn của khách')}</span>
                    {contextName ? <span className="min-w-0 truncate text-xs text-muted-foreground">{contextName}</span> : null}
                  </div>
                  {shipConnected ? (
                    <CustomerOrdersList
                      accountId={activeAccountId || null}
                      threadId={activeThreadId || null}
                      onCreateOrder={() => setSelectedAction(NHANH_SHIP_ACTIONS.find(a => a.action === 'createOrder') || null)}
                    />
                  ) : (
                    <div className="p-4"><ConnectPanel compact onChanged={() => void refreshShip()} /></div>
                  )}
                </div>
              )}

              {/* ── Generic action execution form ──────────────── */}
              {selectedIntegration && selectedAction && selectedAction.action !== 'createOrder' && !isShipNhanh && (
                <div className="flex-1 overflow-y-auto p-4 space-y-4">
                  {/* Back + action header */}
                  <div className="flex items-center gap-2">
                    <PanelBackButton onClick={handleBackToActions} />
                    <div className="min-w-0 flex-1">
                      <span className="text-base font-semibold text-foreground flex items-center gap-1.5">{ACTION_ICONS[selectedAction.action] || <LightningIcon className="w-4 h-4" />} {selectedAction.label}</span>
                      <span className="block truncate text-[0.6875rem] text-muted-foreground">{selectedIntegration.name}</span>
                    </div>
                    {/* Pin button in detail view */}
                    <div className="relative flex-shrink-0">
                      {(() => {
                        const detailPinKey = `${selectedIntegration.id}:${selectedAction.action}:detail`;
                        const isPinned = pinnedIntegrationShortcuts.some(
                          s => s.integrationId === selectedIntegration.id && s.action === selectedAction.action
                        );
                        return (
                          <>
                            <button
                              onClick={() => {
                                if (isPinned) {
                                  const s = pinnedIntegrationShortcuts.find(p => p.integrationId === selectedIntegration.id && p.action === selectedAction.action);
                                  if (s) unpinIntegrationShortcut(s.id);
                                } else {
                                  setPinPickerKey(detailPinKey);
                                }
                              }}
                              title={isPinned ? tr('Gỡ ghim khỏi toolbar') : tr('Ghim tính năng này ra thanh toolbar')}
                              className={`w-7 h-7 rounded-lg flex items-center justify-center text-sm transition-colors
                                ${isPinned ? 'text-yellow-400 bg-yellow-400/10 hover:bg-red-500/15 hover:text-red-400' : 'text-muted-foreground hover:text-yellow-400 hover:bg-yellow-400/10'} press-sm`}
                            >
                              {isPinned ? <PinIcon className="w-4 h-4" /> : <MapPinIcon className="w-4 h-4" />}
                            </button>
                            {pinPickerKey === detailPinKey && (
                              <PinIconPicker
                                onSelect={icon => {
                                  pinIntegrationShortcut({
                                    integrationId: selectedIntegration.id,
                                    integrationType: selectedIntegration.type,
                                    integrationName: selectedIntegration.name,
                                    action: selectedAction.action,
                                    actionLabel: selectedAction.label,
                                    icon,
                                  });
                                  setPinPickerKey(null);
                                }}
                                onClose={() => setPinPickerKey(null)}
                              />
                            )}
                          </>
                        );
                      })()}
                    </div>
                  </div>

                  {/* Param fields */}
                  <div className="space-y-3">
                    {selectedAction.fields.map(field => (
                      <div key={field.key}>
                        <label className="block text-xs text-muted-foreground mb-1.5 font-medium">
                          {field.label}
                          {field.optional && <span className="text-muted-foreground font-normal ml-1">{tr('(tùy chọn)')}</span>}
                        </label>
                        {field.type === 'select' ? (
                          <Select
                            value={params[field.key] || ''}
                            onChange={e => setParams(p => ({ ...p, [field.key]: e.target.value }))}
 wrapperClassName="w-full"
                          >
                            {field.options?.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                          </Select>
                        ) : field.type === 'number' ? (
                          <NumberInput
                            value={params[field.key] || ''}
                            onChange={digits => setParams(p => ({ ...p, [field.key]: digits }))}
                            placeholder={field.placeholder}
                            onKeyDown={e => { if (e.key === 'Enter') handleExecute(); }}
                            className="w-full bg-card border border-border rounded-xl px-3 py-2 text-sm text-foreground placeholder-subtle-foreground focus:outline-none focus:border-blue-500 transition-colors"
                            autoFocus={selectedAction.fields.indexOf(field) === 0}
                          />
                        ) : (
                          <Input
                            type="text"
                            value={params[field.key] || ''}
                            onChange={e => setParams(p => ({ ...p, [field.key]: e.target.value }))}
                            placeholder={field.placeholder}
                            onKeyDown={e => { if (e.key === 'Enter') handleExecute(); }}
                            className="w-full"
                            autoFocus={selectedAction.fields.indexOf(field) === 0}
                          />
                        )}
                      </div>
                    ))}
                  </div>

                  {/* Execute */}
                  <button onClick={handleExecute} disabled={executing}
                    className="w-full py-2.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-sm font-semibold rounded-xl transition-colors press">
                    {executing ? (
                      <span className="flex items-center justify-center gap-2">
                        {trx('<0/>Đang thực hiện...', { 0: <Spinner size={4} /> })}
                      </span>
                    ) : <span className="flex items-center gap-1.5 justify-center">{ACTION_ICONS[selectedAction.action] || <LightningIcon className="w-4 h-4" />} {tr('Thực hiện')}</span>}
                  </button>

                  {/* Error */}
                  {error && (
                    <div className="bg-red-900/30 border border-red-700/50 rounded-xl px-4 py-3">
                      <p className="text-xs text-red-300"><CloseIcon className="w-4 h-4 inline" /> {error}</p>
                    </div>
                  )}

                  {/* Result */}
                  {result !== null && !error && (
                    <div>
                      <p className="text-xs text-muted-foreground mb-2 font-medium">{trx('<0/> Kết quả:', { 0: <ChartIcon className="w-4 h-4 inline" /> })}</p>
                      {formatResult(selectedAction.action, result)}
                      {resultMeta && PAGED_ACTIONS.has(executedAction || selectedAction.action) && (resultMeta.page > 1 || resultMeta.hasNext) && (
                        <div className="mt-3 flex items-center justify-between gap-2 text-[0.6875rem] text-muted-foreground">
                          <button
                            onClick={() => handlePageChange(resultMeta.page - 1)}
                            disabled={executing || resultMeta.page <= 1}
                            className="px-3 py-1.5 rounded-lg bg-card border border-border disabled:opacity-40 hover:border-blue-500/40 press"
                          >
                            {tr('← Trang trước')}
                          </button>
                          <span>
                            {trx('Trang {{page}}{{v1}}', { page: resultMeta.page, v1: typeof resultMeta.total === 'number' ? tr(' · Tổng ~ {{total}}', { total: resultMeta.total }) : '' })}
                          </span>
                          <button
                            onClick={() => handlePageChange(resultMeta.page + 1)}
                            disabled={executing || !resultMeta.hasNext}
                            className="px-3 py-1.5 rounded-lg bg-card border border-border disabled:opacity-40 hover:border-blue-500/40 press"
                          >
                            {tr('Trang sau →')}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {!selectedIntegration && (
                <div className="flex-1 flex items-center justify-center">
                  <p className="text-sm text-muted-foreground">{tr('← Chọn một tích hợp')}</p>
                </div>
              )}
            </div>
          </div>
        )}
    </div>
  );
}

